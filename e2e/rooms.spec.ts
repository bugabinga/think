import {
	type BrowserContext,
	test as base,
	expect,
	type Page,
	type Request,
	type Response,
} from "@playwright/test"
import type { RoomState } from "../src/room-model"
import type { Batch } from "../src/room-storage"
import { at, titleNode } from "./helpers"

const createPath = "/api/rooms"
const statePath = `${createPath}/state`
const editPath = `${createPath}/edits`
const synced = (page: Page) => page.getByRole("button", { name: /^Live room: Synced\. 0 pending edits\./ })
const offline = (page: Page, count: number) =>
	page.getByRole("button", { name: new RegExp(`^Live room: Offline\\. ${count} pending edit`) })
const ready = (page: Page) => page.waitForFunction(() => window.think?.app.ready)
const doc = (page: Page) => page.evaluate(() => window.think.app.doc())

// Read canvas backing state to locate targets; all mutations go through keyboard, pointer or form controls.
const nodes = (page: Page) =>
	page.evaluate(() => {
		const { g } = window.think.app
		return Array.from({ length: g.nodeEnd }, (_, i) => i)
			.filter((i) => g.alive(i))
			.map((i) => ({ i, title: g.title[i], note: g.note[i], x: g.x[i], y: g.y[i] }))
	})

async function selectNode(page: Page, title: string) {
	const node = (await nodes(page)).find((node) => node.title === title)
	if (!node) throw new Error(`Missing canvas node: ${title}`)
	const point = await at(page, node.i)
	await page.mouse.click(point.x, point.y)
}

async function notesOnSelection(page: Page, value: string) {
	await page.keyboard.press("Enter")
	await expect(page.getByRole("textbox", { name: "Title" })).toBeVisible()
	const notes = page.getByRole("textbox", { name: "Notes", exact: true })
	if (!(await notes.isVisible())) await page.getByRole("button", { name: "Edit notes" }).click()
	await notes.fill(value)
	await notes.press("Escape")
}

async function expectNode(page: Page, title: string, note = "") {
	await expect
		.poll(() => nodes(page))
		.toEqual(expect.arrayContaining([expect.objectContaining({ title, note })]))
}

const batch = (request: Request): Batch => request.postDataJSON()
const editResponse = (page: Page, value: string) =>
	page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === editPath &&
			batch(response.request()).ops.some((op) => "value" in op && op.value === value),
	)

async function acknowledged(response: Response): Promise<RoomState> {
	expect(response.status(), "Go server room state response").toBe(200)
	return response.json()
}

function audit(context: BrowserContext) {
	const requests: Promise<{ url: string; headers: Record<string, string>; body: string }>[] = []
	const posts: unknown[] = []
	const errors: string[] = []
	const messages: string[] = []
	context.on("request", (request) => {
		const url = request.url()
		const body = request.postData() ?? ""
		if (request.method() === "POST" && [createPath, editPath].includes(new URL(url).pathname))
			posts.push(request.postDataJSON())
		requests.push(request.allHeaders().then((headers) => ({ url, headers, body })))
	})
	context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)))
	context.on("console", (message) => messages.push(message.text()))
	return { requests, posts, errors, messages }
}

function coordinateFields(value: unknown): string[] {
	if (!value || typeof value !== "object") return []
	return Object.entries(value).flatMap(([key, child]) =>
		/^(x|y|z|pos|position|positions|coords|coordinates|layout|view|doc)$/i.test(key)
			? [key]
			: coordinateFields(child),
	)
}

const test = base.extend<{
	room: {
		host: Page
		peer: Page
		hostPosts: unknown[]
		join: () => Promise<void>
	}
}>({
	room: async ({ browser, baseURL }, use) => {
		if (!baseURL || new URL(baseURL).hostname !== "127.0.0.1")
			throw new Error("Room tests require a loopback server")
		const options = { baseURL, viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" as const }
		const hostContext = await browser.newContext(options)
		const peerContext = await browser.newContext(options)
		const hostAudit = audit(hostContext)
		const peerAudit = audit(peerContext)
		let token: string | undefined
		try {
			const host = await hostContext.newPage()
			const peer = await peerContext.newPage()
			await Promise.all([host.goto("/"), peer.goto("/")])
			await Promise.all([ready(host), ready(peer)])
			await use({
				host,
				peer,
				hostPosts: hostAudit.posts,
				async join() {
					await hostContext.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL })
					await host.getByRole("button", { name: "Start live room", exact: true }).click()
					const confirm = host.getByRole("dialog", { name: "Start a live room?" })
					await expect(confirm).toBeVisible()
					expect(hostAudit.posts, "no upload before confirmation").toHaveLength(0)
					const original = await nodes(host)
					await confirm.getByRole("button", { name: "Start live room", exact: true }).click()
					await expect(host).toHaveURL(/\/\?live=1#r=[a-f0-9]{32}$/)
					const roomURL = host.url()
					token = new URL(roomURL).hash.slice(3)
					await expect(synced(host)).toBeVisible()
					const [created] = hostAudit.posts as Pick<RoomState, "nodes" | "links">[]
					expect(
						Object.values(created.nodes)
							.map(({ title }) => title)
							.sort(),
						"creation snapshot titles",
					).toEqual(original.map(({ title }) => title).sort())
					await expect(host.locator("#share")).toBeHidden()
					await host.getByRole("button", { name: "Copy invite", exact: true }).click()
					await expect(host.locator("#toast")).toContainText("Invite link copied.")
					const invite = await host.evaluate(() => navigator.clipboard.readText())
					expect(invite === roomURL, "clipboard contains exactly the fragment invite, not a snapshot").toBe(
						true,
					)
					expect(
						(await host.locator("body").textContent())?.includes(token),
						"copy confirmation does not render invite",
					).toBe(false)
					const get = peer.waitForResponse((response) => new URL(response.url()).pathname === statePath)
					const response = await peer.goto(invite)
					expect(response?.headers()["referrer-policy"]).toBe("no-referrer")
					await expect(synced(peer)).toBeVisible()
					expect(
						Object.values((await acknowledged(await get)).nodes)
							.map(({ title }) => title)
							.sort(),
						"peer's initial server state",
					).toEqual(original.map(({ title }) => title).sort())
				},
			})
			for (const [page, log] of [
				[host, hostAudit],
				[peer, peerAudit],
			] as const) {
				const secret = token
				const redact = (message: string) => (secret ? message.replaceAll(secret, "[redacted]") : message)
				expect.soft(log.errors.map(redact), "uncaught page errors").toEqual([])
				expect
					.soft(log.posts.flatMap(coordinateFields), "no coordinates in creation or edit POSTs")
					.toEqual([])
				if (!secret) continue
				let authenticated = 0
				for (const { url, headers, body } of await Promise.all(log.requests)) {
					const target = new URL(url)
					const roomAPI = target.origin === baseURL && [statePath, editPath].includes(target.pathname)
					if (roomAPI) authenticated++
					expect
						.soft(
							headers.authorization === (roomAPI ? `Bearer ${secret}` : undefined),
							"Bearer only on same-origin room API",
						)
						.toBe(true)
					const outsideAuth = Object.entries(headers).filter(([name]) => name !== "authorization")
					expect
						.soft(
							JSON.stringify([url, body, outsideAuth]).includes(secret),
							"invite absent from request URL, body and other headers",
						)
						.toBe(false)
				}
				expect.soft(authenticated, "browser made authenticated room requests").toBeGreaterThan(0)
				const ui = (await page.locator("body").textContent()) ?? ""
				expect
					.soft(
						[...log.messages, ui].some((text) => text.includes(secret)),
						"invite absent from console and UI",
					)
					.toBe(false)
			}
		} finally {
			await Promise.all([hostContext.close(), peerContext.close()])
		}
	},
})

async function newIdea(page: Page, name: string) {
	await page.keyboard.press("n")
	await titleNode(page, name)
	await expectNode(page, name)
}

async function leave(page: Page) {
	await page.getByRole("button", { name: "Leave room" }).click()
	await expect(page).toHaveURL(/\/$/)
	await ready(page)
}

test("live rooms sync metadata and per-field LWW without sharing either browser's layout or private canvas", async ({
	room,
}) => {
	const { host, peer, join, hostPosts } = room
	await newIdea(host, "Plan")
	await newIdea(peer, "Peer's private idea")
	// Persist the peer's original normally before navigating away from their private canvas.
	await peer.waitForFunction(() => !window.think.app.unsaved && !window.think.app.awake)
	await peer.evaluate(() => window.think.quiet())
	const hostOriginal = await doc(host)
	const peerOriginal = await doc(peer)
	await join()
	await expectNode(peer, "Plan")
	expect(await nodes(peer)).toHaveLength(1)
	const [peerPosition] = await nodes(peer)
	const [hostPosition] = await nodes(host)
	const point = await at(host, hostPosition.i)
	const beforeDrag = hostPosts.length
	await host.mouse.move(point.x, point.y)
	await host.mouse.down()
	await host.mouse.move(point.x + 180, point.y + 105, { steps: 8 })
	await host.mouse.up()
	await host.waitForFunction(() => !window.think.app.awake)
	const [moved] = await nodes(host)
	expect(moved.x).toBeGreaterThan(hostPosition.x + 100)
	// Let the live transport run after the drag before navigation can cancel any request.
	await host.waitForResponse((response) => new URL(response.url()).pathname === statePath)
	await host.reload()
	await expect(synced(host)).toBeVisible()
	await expect.poll(async () => (await nodes(host))[0]?.x).toBeCloseTo(moved.x)
	expect(await nodes(peer)).toEqual([peerPosition])
	expect(hostPosts, "drag and reload did not publish layout changes").toHaveLength(beforeDrag)

	await selectNode(host, "Plan")
	const branch = host.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === editPath &&
			batch(response.request()).ops.some((op) => op.kind === "link.add"),
	)
	await host.keyboard.press("b")
	await acknowledged(await branch)
	await titleNode(host, "Milestone")
	await expectNode(peer, "Milestone")
	await expect(synced(host)).toBeVisible()
	await host.waitForFunction(() => !window.think.app.awake)
	const [a, b] = await Promise.all((await nodes(host)).map(({ i }) => at(host, i)))
	await host.mouse.click((a.x + b.x) / 2, (a.y + b.y) / 2)
	await host.getByRole("button", { name: "Depends", exact: true }).click()
	await host.getByRole("button", { name: "Flip direction" }).click()
	await host.getByRole("button", { name: "Edit link label" }).click()
	const label = host.getByRole("textbox", { name: "Link label" })
	await label.fill("blocks release")
	await label.press("Escape")
	await expect
		.poll(() =>
			peer.evaluate(() => {
				const { app } = window.think
				return app.doc().links.map(([a, b, type, label]) => [app.g.title[a], app.g.title[b], type, label])
			}),
		)
		.toEqual([["Milestone", "Plan", 1, "blocks release"]])
	await expect(synced(host)).toBeVisible()

	await host.context().setOffline(true)
	await selectNode(host, "Plan")
	await titleNode(host, "Host queued title")
	await expect(offline(host, 1)).toBeVisible()
	await selectNode(peer, "Plan")
	await titleNode(peer, "Peer accepted title")
	await selectNode(peer, "Peer accepted title")
	const note = "## Peer review\n\n**Ready** for launch."
	const peerAck = editResponse(peer, note)
	await notesOnSelection(peer, note)
	const peerState = await acknowledged(await peerAck)
	expect(Object.values(peerState.nodes)).toContainEqual(
		expect.objectContaining({ title: "Peer accepted title", note }),
	)
	await expectNode(host, "Host queued title")

	const hostAck = editResponse(host, "Host queued title")
	await host.context().setOffline(false)
	const final = await acknowledged(await hostAck)
	expect(final.rev).toBeGreaterThan(peerState.rev)
	expect(Object.values(final.nodes)).toContainEqual(
		expect.objectContaining({ title: "Host queued title", note }),
	)
	await Promise.all([
		expectNode(host, "Host queued title", note),
		expectNode(peer, "Host queued title", note),
	])
	await expect(synced(host)).toBeVisible()
	await expect(synced(peer)).toBeVisible()
	await Promise.all([leave(host), leave(peer)])
	expect(await doc(host)).toEqual(hostOriginal)
	expect(await doc(peer)).toEqual(peerOriginal)
})

test("live room reload retries a lost POST acknowledgment without overwriting a later peer edit", async ({
	room,
}) => {
	const { host, peer, join } = room
	await newIdea(host, "Draft")
	await join()
	await expectNode(peer, "Draft")

	let phase: "lose-ack" | "disconnected" | "online" = "lose-ack"
	let lost: { batch: Batch; status: number; state: RoomState } | undefined
	await host.route(
		(url) => [editPath, statePath].includes(url.pathname),
		async (route) => {
			if (phase === "disconnected") return route.abort("internetdisconnected")
			if (phase === "online" || new URL(route.request().url()).pathname === statePath) return route.continue()
			phase = "disconnected"
			const response = await route.fetch({ timeout: 5000, maxRedirects: 0 })
			lost = { batch: batch(route.request()), status: response.status(), state: await response.json() }
			await route.abort("connectionreset")
		},
	)
	await selectNode(host, "Draft")
	await titleNode(host, "Applied, ACK lost")
	await expect(offline(host, 1)).toBeVisible()
	if (!lost) throw new Error("No real POST response intercepted before disconnect")
	expect(lost.status).toBe(200)
	await expectNode(peer, "Applied, ACK lost")

	await selectNode(peer, "Applied, ACK lost")
	const peerAck = editResponse(peer, "Later peer title")
	await titleNode(peer, "Later peer title")
	const peerState = await acknowledged(await peerAck)
	expect(peerState.rev).toBe(lost.state.rev + 1)
	const note = "Still pending through reload"
	await selectNode(host, "Applied, ACK lost")
	await notesOnSelection(host, note)
	await expect(offline(host, 2)).toBeVisible()
	await expectNode(peer, "Later peer title")

	await host.reload()
	await ready(host)
	await expect(offline(host, 2)).toBeVisible()
	await expectNode(host, "Applied, ACK lost", note)

	const retry = editResponse(host, "Applied, ACK lost")
	const recovered = editResponse(host, note)
	phase = "online"
	const retryResponse = await retry
	expect(batch(retryResponse.request()), "replay original client, sequence, and operations").toEqual(
		lost.batch,
	)
	const retryState = await acknowledged(retryResponse)
	expect(retryState.rev, "duplicate did not create a revision").toBe(peerState.rev)
	expect(Object.values(retryState.nodes)).toContainEqual(
		expect.objectContaining({ title: "Later peer title" }),
	)
	const recoveredResponse = await recovered
	expect(batch(recoveredResponse.request())).toMatchObject({
		client: lost.batch.client,
		seq: lost.batch.seq + 1,
	})
	expect((await acknowledged(recoveredResponse)).rev).toBe(peerState.rev + 1)
	await Promise.all([expectNode(host, "Later peer title", note), expectNode(peer, "Later peer title", note)])
	await expect(synced(host)).toBeVisible()
	await host.reload()
	await expect(synced(host)).toBeVisible()
	await expectNode(host, "Later peer title", note)
})
