import { type APIRequestContext, expect, type Page, test } from "@playwright/test"
import type { NodeData, Op, RoomState } from "../src/room-model"

const a = "1".repeat(32)
const b = "2".repeat(32)
const edge = "3".repeat(32)
const remote = "4".repeat(32)
const idea = (title: string): NodeData => ({ title, icon: "", note: "", color: 0, flags: 4 })
const endpoint = "/api/rooms"

async function room(request: APIRequestContext, page: Page) {
	const res = await request.post(endpoint, {
		data: {
			nodes: { [a]: idea("Alpha"), [b]: idea("Beta") },
			links: { [edge]: { a, b, type: 0, label: "Original" } },
		},
	})
	expect(res.status()).toBe(201)
	const { token } = await res.json()
	const headers = { Authorization: `Bearer ${token}` }
	const submitted: Op[] = []
	page.on("request", (req) => {
		if (req.method() === "POST" && new URL(req.url()).pathname === `${endpoint}/edits`)
			submitted.push(...req.postDataJSON().ops)
	})
	await page.goto(`/?live=1#r=${token}`)
	await expect.poll(() => page.evaluate(() => window.think?.app.ready ?? false)).toBe(true)
	let seq = 0
	return {
		submitted,
		async state(): Promise<RoomState> {
			const got = await request.get(`${endpoint}/state`, { headers })
			expect(got.status()).toBe(200)
			return got.json()
		},
		async edit(...ops: Op[]) {
			const saved = await request.post(`${endpoint}/edits`, {
				headers,
				data: { client: remote, seq: ++seq, ops },
			})
			expect(saved.status()).toBe(200)
		},
	}
}

const nodeSet = (field: string, value: string): Op => ({ kind: "node.set", id: a, field, value })
const labelSet = (value: string): Op => ({ kind: "link.set", id: edge, field: "label", value })

async function selectAlpha(page: Page) {
	await page.evaluate(() => {
		const { app } = window.think
		app.select([app.g.title.indexOf("Alpha")])
	})
}

test("remote title and note winners replace focused values without interrupting unrelated IME typing", async ({
	request,
	page,
}) => {
	const live = await room(request, page)
	await selectAlpha(page)
	await page.keyboard.press("Enter")
	const title = page.getByRole("textbox", { name: "Title" })
	await expect(title).toBeFocused()
	await title.evaluate((field: HTMLInputElement) => field.setSelectionRange(2, 2))
	await live.edit(nodeSet("title", "Remote title"))
	await expect(title).toHaveValue("Remote title")
	await expect(title).toBeFocused()
	expect(await title.evaluate((field: HTMLInputElement) => field.selectionStart)).toBe(2)

	const ime = await page.context().newCDPSession(page)
	await title.selectText()
	await ime.send("Input.imeSetComposition", { text: "候", selectionStart: 1, selectionEnd: 1 })
	await expect(title).toHaveValue("候")
	await live.edit(nodeSet("note", "Remote preview"), nodeSet("icon", "emoji:🌱"))
	await expect(page.getByRole("button", { name: "Edit notes" })).toHaveText("Remote preview")
	await expect(title).toBeFocused()
	await expect(title).toHaveValue("候")
	expect(live.submitted).toEqual([])
	await ime.send("Input.insertText", { text: "候補" })
	await expect.poll(async () => (await live.state()).nodes[a].title).toBe("候補")
	expect(live.submitted).toEqual([nodeSet("title", "候補")])

	await page.getByRole("button", { name: "Edit notes" }).click()
	const note = page.getByRole("textbox", { name: "Notes" })
	await expect(note).toBeFocused()
	await live.edit(nodeSet("note", "Remote note"))
	await expect(note).toHaveValue("Remote note")
	await expect(note).toBeFocused()
	await note.press("End")
	await note.press("!")
	await expect.poll(async () => (await live.state()).nodes[a].note).toBe("Remote note!")
	expect(live.submitted).toEqual([nodeSet("title", "候補"), nodeSet("note", "Remote note!")])
})

test("a remote label winner supersedes an active composition without sending its stale draft", async ({
	request,
	page,
}) => {
	const live = await room(request, page)
	await page.evaluate(() => {
		const { app } = window.think
		app.select([], [app.g.linkBetween(app.g.title.indexOf("Alpha"), app.g.title.indexOf("Beta"))])
	})
	await page.keyboard.press("Enter")
	const label = page.getByRole("textbox", { name: "Link label" })
	await expect(label).toBeFocused()
	await live.edit(labelSet("Before composing"))
	await expect(label).toHaveValue("Before composing")

	const ime = await page.context().newCDPSession(page)
	await label.selectText()
	await ime.send("Input.imeSetComposition", { text: "下書", selectionStart: 2, selectionEnd: 2 })
	await expect(label).toHaveValue("下書")
	await live.edit(labelSet("Remote label"))
	await expect
		.poll(() => page.evaluate(() => [...window.think.app.g.linkLabels.values()]))
		.toEqual(["Remote label"])
	await expect(label).toHaveValue("下書")
	await ime.send("Input.insertText", { text: "下書き" })
	await expect(label).toHaveValue("Remote label")
	await expect(label).toBeFocused()
	await label.press("End")
	await label.press("!")
	await expect.poll(async () => (await live.state()).links[edge].label).toBe("Remote label!")
	expect(live.submitted).toEqual([labelSet("Remote label!")])
})

test("room undo and redo use fresh IDs for retired nodes and their incident links", async ({
	request,
	page,
}) => {
	const live = await room(request, page)
	await selectAlpha(page)
	await page.keyboard.press("Delete")
	const remaining = async () => {
		const state = await live.state()
		return [Object.keys(state.nodes), Object.keys(state.links)]
	}
	await expect.poll(remaining).toEqual([[b], []])
	const retired = new Set([a, edge])
	for (let cycle = 0; cycle < 2; cycle++) {
		if (cycle) {
			await page.locator("#redo").click()
			await expect.poll(remaining).toEqual([[b], []])
		}
		await page.locator("#undo").click()
		await expect.poll(async () => (await live.state()).rev).toBe(cycle ? 4 : 2)
		const now = await live.state()
		const [node] = Object.keys(now.nodes).filter((id) => id !== b)
		const [link] = Object.keys(now.links)
		expect(Object.keys(now.nodes)).toHaveLength(2)
		expect(Object.keys(now.links)).toHaveLength(1)
		for (const fresh of [node, link]) {
			expect(fresh).toMatch(/^[a-f0-9]{32}$/)
			expect(retired.has(fresh)).toBe(false)
			retired.add(fresh)
		}
		expect(now.nodes[node]).toEqual(idea("Alpha"))
		expect(now.links[link]).toEqual({ a: node, b, type: 0, label: "Original" })
	}
})
