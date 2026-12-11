import { expect, test } from "@playwright/test"
import { SAVE_DELAY, STORE_PATIENCE, VIEW_SAVE_EVERY } from "../src/timing"
import { at, FRAME, link, open, place, ready, saved, settle, state, tick } from "./helpers"

let errors: string[]
test.beforeEach(async ({ page }) => {
	errors = await open(page)
})
test.afterEach(() => expect(errors).toEqual([]))

test("link types and direction are set in the toolbar, with one undo step each", async ({ page }) => {
	const [a, b] = await place(page, [
		[600, 400],
		[300, 300],
	])
	await link(page, b, a)
	await page.evaluate(
		([a, b]) => {
			window.think.app.setTitle(a, "Goal")
			window.think.app.setTitle(b, "Step")
		},
		[a, b],
	)
	const pa = await at(page, a)
	const pb = await at(page, b)
	await page.mouse.click((pa.x + pb.x) / 2, (pa.y + pb.y) / 2)
	await expect(page.locator("#panel .count")).toHaveText("1 link · Group")
	await page.getByRole("button", { name: "Depends" }).click()
	await expect(page.locator("#panel .count")).toHaveText("Step→Goal") // which way, in words
	await page.getByRole("button", { name: "Flip direction" }).click()
	await expect(page.locator("#panel .count")).toHaveText("Goal→Step")
	expect((await state(page)).links).toEqual([[a, b, 1]])
	await page.keyboard.press("Control+z")
	expect((await state(page)).links).toEqual([[b, a, 1]])
	await page.keyboard.press("Control+z")
	expect((await state(page)).links).toEqual([[b, a, 0]])
})

test("the sheet edits title, icon and notes; titles widen the node", async ({ page }) => {
	const [a] = await place(page, [[500, 400]])
	await page.keyboard.press("Enter") // ends naming the new node
	await page.keyboard.press("Enter") // opens it
	const title = page.getByRole("textbox", { name: "Title" })
	await expect(title).toBeFocused()
	await title.fill("A rather long title for a node")
	expect(await page.evaluate((a) => window.think.app.g.hw[a], a)).toBeGreaterThan(80)
	// one undo step for the whole title
	await title.press("Enter")
	await page.locator("#undo").click()
	expect(await page.evaluate((a) => window.think.app.g.title[a], a)).toBe("")
	await page.locator("#redo").click()

	await page.getByRole("button", { name: "Icon" }).click()
	await page.getByRole("searchbox", { name: "Search icons" }).fill("rocket")
	await page.getByRole("option").first().click()
	expect(await page.evaluate((a) => window.think.app.g.icon[a], a)).toBe("emoji:🚀")
	await expect(page.getByRole("button", { name: "Icon" })).toBeFocused() // focus stays in the sheet
	const count = (await state(page)).nodes.length
	await page.keyboard.press("n") // a canvas key: nothing here
	expect((await state(page)).nodes).toHaveLength(count)
	await page.getByRole("button", { name: "Icon" }).click()
	await page.getByRole("button", { name: "Icons", exact: true }).click()
	await page.getByRole("searchbox", { name: "Search icons" }).fill("house")
	await page.getByRole("option", { name: "house", exact: true }).click()
	expect(await page.evaluate((a) => window.think.app.g.icon[a], a)).toBe("lucide:house")

	await page.getByRole("button", { name: "Edit notes" }).click()
	const notes = page.getByRole("textbox", { name: "Notes" })
	await notes.fill(
		'# Heading\n\n- one\n- **two**\n\n<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>[x](javascript:window.pwned=1)',
	)
	await title.focus()
	const md = page.locator(".md")
	await expect(md.locator("h1")).toHaveText("Heading")
	await expect(md.locator("strong")).toHaveText("two")
	expect(await md.locator("script").count()).toBe(0)
	expect(await md.locator("[onerror]").count()).toBe(0)
	expect(await md.locator('a[href^="javascript"]').count()).toBe(0)
	await tick(page, FRAME)
	expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined()

	await page.keyboard.press("Escape")
	await expect(page.locator("#sheet")).toBeHidden()
})

test("a share link opens the canvas without touching your own, until you keep it", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"])
	const [a, b] = await place(page, [
		[600, 400],
		[300, 300],
	])
	await link(page, b, a)
	await page.locator("#share").click()
	await expect(page.locator("#toast")).toContainText("Link copied")
	const url = await page.evaluate(() => navigator.clipboard.readText())
	expect(url).toContain("#c=")
	// change the own canvas, then open the link
	await page.mouse.click(1000, 650)
	await page.keyboard.press("Escape")
	await page.mouse.click(1000, 650)
	expect((await state(page)).nodes).toHaveLength(3)
	await page.goto(url)
	await ready(page)
	await expect(page.locator("#banner")).toBeVisible()
	expect((await state(page)).nodes).toHaveLength(2)
	await page.getByRole("button", { name: "Back to mine" }).click()
	await tick(page, FRAME)
	expect((await state(page)).nodes).toHaveLength(3)
	expect(page.url()).not.toContain("#")
	await expect(page.locator("#banner")).toBeHidden()
	// browser back to the link and forward out again: the own canvas returns either way
	await page.goto(url)
	await ready(page)
	await expect(page.locator("#banner")).toBeVisible()
	await page.goBack()
	await tick(page, FRAME)
	expect((await state(page)).nodes).toHaveLength(3)
	await expect(page.locator("#banner")).toBeHidden()
	// keep it: it replaces the own canvas and survives a reload
	await page.goto(url)
	await ready(page)
	await page.locator("#keep").click()
	await expect(page.locator("#toast")).toContainText("replaces your own")
	await page.keyboard.press("Escape") // yours had nodes: asked first, and Esc is no
	await expect(page.locator("#toast")).not.toHaveClass(/show/)
	await expect(page.getByRole("button", { name: "Replace mine" })).toBeHidden() // no Tab reaches it
	await expect(page.locator("#banner")).toBeVisible()
	await page.locator("#keep").click()
	await page.getByRole("button", { name: "Replace mine" }).click()
	await expect(page.locator("#banner")).toBeHidden()
	await page.mouse.click(1000, 100)
	await page.keyboard.press("Escape")
	await page.mouse.click(1000, 100)
	await tick(page, FRAME)
	expect((await state(page)).nodes).toHaveLength(3)
	await saved(page)
	await page.reload()
	await ready(page)
	await tick(page, FRAME)
	expect((await state(page)).nodes).toHaveLength(3)
})

test("a stored canvas that cannot be read is set aside, never overwritten", async ({ page }) => {
	// this page must not save over the planted canvas as it unloads
	await page.evaluate(() => {
		const stop = (e: Event) => e.stopImmediatePropagation()
		addEventListener("pagehide", stop, true)
		document.addEventListener("visibilitychange", stop, true)
	})
	await page.evaluate(
		() =>
			new Promise<void>((done) => {
				const open = indexedDB.open("keyval-store")
				open.onupgradeneeded = () => open.result.createObjectStore("keyval")
				open.onsuccess = () => {
					const tx = open.result.transaction("keyval", "readwrite")
					tx.objectStore("keyval").put(
						{ v: 1, nodes: [[0, 0, 0, 0, 0, "x".repeat(300)]], links: [] },
						"think-doc",
					)
					tx.oncomplete = () => done()
				}
			}),
	)
	await page.reload()
	await ready(page)
	await expect(page.locator("#toast")).toContainText("set aside")
	const kept = await page.evaluate(
		() =>
			new Promise((done) => {
				const open = indexedDB.open("keyval-store")
				open.onsuccess = () => {
					const req = open.result.transaction("keyval").objectStore("keyval").get("think-doc-unreadable")
					req.onsuccess = () => done(req.result)
				}
			}),
	)
	expect(kept).toMatchObject({ nodes: [[0, 0, 0, 0, 0, "x".repeat(300)]] })
})

test("large canvases are shared through the server", async ({ page, context }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"])
	await page.evaluate(() => {
		const nodes = Array.from({ length: 400 }, (_, i) => [
			i,
			(i % 20) * 90,
			Math.floor(i / 20) * 90,
			i % 8,
			0,
			Math.random().toString(36),
		])
		window.think.app.replace({ v: 1, nodes, links: [] } as never)
	})
	await page.locator("#share").click()
	await expect(page.locator("#toast")).toContainText("Link copied")
	const url = await page.evaluate(() => navigator.clipboard.readText())
	expect(url).toMatch(/#s=[\w-]{16}$/)
	await page.goto("about:blank")
	await page.goto(url)
	await ready(page)
	await expect(page.locator("#banner")).toBeVisible()
	expect((await state(page)).nodes).toHaveLength(400)
	await page.goto("/#s=AAAAAAAAAAAAAAAA")
	await ready(page)
	await expect(page.locator("#toast")).toContainText("broken")
	// a server that fails just now keeps the link, to try again
	await page.route("**/api/shares/*", (r) => r.fulfill({ status: 503 }))
	await page.goto(url)
	await ready(page)
	await expect(page.locator("#toast")).toContainText("just now")
	expect(page.url()).toBe(url)
	await page.unroute("**/api/shares/*")
	await page.reload()
	await ready(page)
	await expect(page.locator("#banner")).toBeVisible()
	// the browser logs the expected 404 of the missing snapshot, and the 503
	errors = errors.filter((e) => !e.includes("404") && !e.includes("503"))
})

test("typing on a selected untitled node names it", async ({ page }) => {
	const [a] = await place(page, [[600, 400]])
	const p = await at(page, a)
	await page.mouse.click(p.x, p.y)
	await page.keyboard.type("Idea")
	await expect(page.locator(".namer")).toHaveValue("Idea") // named in place, the sheet stays shut
	await expect(page.locator("#sheet")).toBeHidden()
	const title = () => page.evaluate((i) => window.think.app.g.title[i], a)
	expect(await title()).toBe("Idea")
	// one undo step for the whole title
	await page.keyboard.press("Enter")
	await page.keyboard.press("Control+z")
	expect(await title()).toBe("")
})

test("Escape takes a new node back; F2 renames; Ctrl+Z in a new node's name takes back node and name", async ({
	page,
}) => {
	const nodes = async () => (await state(page)).nodes.length
	await page.mouse.click(600, 400)
	await page.keyboard.type("Idea")
	await page.keyboard.press("Escape")
	expect(await nodes()).toBe(0)
	expect(await page.evaluate(() => window.think.app.history.depth)).toBe(0) // nothing to undo either
	// so too where a node was named, kept and deleted before: the new one only shares its id
	await page.mouse.click(600, 400)
	await page.keyboard.type("Alpha")
	await page.keyboard.press("Enter")
	await page.keyboard.press("Delete")
	await page.mouse.click(600, 400)
	await page.keyboard.press("Escape")
	expect(await nodes()).toBe(0)
	await page.mouse.click(600, 400)
	await page.keyboard.press("Enter") // a node with no name, on purpose
	const a = (await state(page)).nodes[0]
	const title = () => page.evaluate((i) => window.think.app.g.title[i], a)
	expect([await title(), await nodes()]).toEqual(["", 1])
	// kept, it stays: a name typed and taken back leaves it as it was, and every step before it
	await page.locator(".swatch").nth(2).click()
	const depth = await page.evaluate(() => window.think.app.history.depth)
	await page.keyboard.type("x")
	await page.keyboard.press("Escape")
	expect([await title(), await nodes()]).toEqual(["", 1])
	expect(
		await page.evaluate((i) => [window.think.app.g.color[i], window.think.app.history.depth], a),
	).toEqual([2, depth])
	await page.keyboard.press("F2")
	await page.keyboard.type("Kept")
	await page.keyboard.press("Enter")
	await page.keyboard.press("F2")
	await expect(page.locator(".namer")).toHaveValue("Kept")
	await page.keyboard.type("!")
	await page.keyboard.press("Escape")
	expect(await title()).toBe("Kept")
	await page.keyboard.press("F2")
	await page.keyboard.type(" Spaced ")
	await page.keyboard.press("Enter")
	expect(await title()).toBe("Spaced") // spaces around a name are dropped
	// a new node and its first name are one step
	await place(page, [[300, 600]])
	await page.keyboard.type("Gone")
	expect(await nodes()).toBe(2)
	await page.keyboard.press("Control+z")
	await expect(page.locator(".namer")).toBeHidden()
	expect(await nodes()).toBe(1)
	expect(await title()).toBe("Spaced")
})

test("clearing a name in a rename never deletes the node; Esc in the notes leaves the sheet open", async ({
	page,
}) => {
	await page.mouse.click(600, 400)
	await page.keyboard.type("Beta")
	await page.keyboard.press("Enter")
	await page.keyboard.press("F2")
	for (let k = 0; k < 6; k++) await page.keyboard.press("Backspace")
	await page.keyboard.press("Enter")
	expect((await state(page)).nodes).toHaveLength(1)
	await page.keyboard.press("Enter") // opens the sheet
	// a click on the sheet itself is no click on the canvas: its keys stay out of the canvas shortcuts
	await page.locator("#sheet header").click({ position: { x: 4, y: 30 } })
	await page.keyboard.press("Delete")
	expect((await state(page)).nodes).toHaveLength(1)
	// anywhere below the notes edits them
	const body = page.locator("#sheet .body")
	const { height } = (await body.boundingBox()) as { height: number }
	await body.click({ position: { x: 40, y: height - 4 } })
	await expect(page.locator("#sheet textarea")).toBeFocused()
	await page.keyboard.press("Escape")
	await expect(page.locator("#sheet textarea")).toHaveCount(0)
	await expect(page.locator("#sheet")).toBeVisible()
	await page.keyboard.press("Escape")
	await expect(page.locator("#sheet")).toBeHidden()
})

test("the selection toolbar is one row on a mid-width window", async ({ page }) => {
	await page.setViewportSize({ width: 768, height: 600 })
	await page.mouse.click(400, 300)
	await page.keyboard.press("Enter")
	await expect(page.locator("#panel")).toHaveClass(/show/)
	const box = await page.locator("#panel").boundingBox()
	expect(box?.height).toBeLessThan(60)
})

test("when the clipboard refuses, the link is shown to copy by hand", async ({ page }) => {
	await place(page, [[600, 400]])
	await page.evaluate(() => {
		const no = () => Promise.reject(new Error("denied"))
		Object.assign(navigator.clipboard, { write: no, writeText: no })
		Object.defineProperty(navigator, "share", { value: undefined })
	})
	await page.locator("#share").click()
	await expect(page.locator("#toast .link")).toHaveValue(/#c=/)
})

test("a long name typed at the screen's edge brings the view along", async ({ page }) => {
	await page.setViewportSize({ width: 600, height: 800 })
	await page.mouse.click(590, 400)
	await page.keyboard.type("A rather long name for a node at the very edge of a narrow window")
	await page.keyboard.press("Enter")
	await settle(page) // the view follows on the way
	const right = await page.evaluate(() => {
		const { app, renderer } = window.think
		const [, , x1] = app.g.bounds([app.g.nodeEnd - 1])
		return (x1 - app.view.x) * app.view.z + renderer.w / 2
	})
	expect(right).toBeLessThanOrEqual(600)
})

test("messages keep clear of the open sheet on a wide, short screen", async ({ page }) => {
	await page.setViewportSize({ width: 768, height: 390 })
	await page.mouse.click(300, 200)
	await page.keyboard.type("Seen")
	await page.keyboard.press("Enter")
	await page.keyboard.press("Enter") // the sheet
	await expect(page.locator("#sheet")).toBeVisible()
	await page.evaluate(() => {
		const t = document.getElementById("toast") as HTMLElement
		t.textContent = "Two fingers pan. One finger cuts links."
		t.classList.add("show")
	})
	const toast = (await page.locator("#toast").boundingBox()) as { x: number; y: number; width: number }
	const sheet = (await page.locator("#sheet").boundingBox()) as { x: number }
	const redo = (await page.locator("#redo").boundingBox()) as { y: number; height: number }
	expect(toast.x + toast.width).toBeLessThanOrEqual(sheet.x)
	expect(toast.y).toBeGreaterThanOrEqual(redo.y + redo.height) // and clear of the corner buttons
})

test("renaming a node at the screen's edge, zoomed in, brings it into view", async ({ page }) => {
	await page.mouse.click(600, 400)
	await page.keyboard.type("Edge case")
	await page.keyboard.press("Enter")
	await page.evaluate(() => {
		const { app } = window.think
		const i = app.g.nodeEnd - 1
		app.view.z = 4
		app.view.x = app.g.x[i] + 480 / 4 // the node's centre 120 px from the left edge: its label past it
		app.view.y = app.g.y[i]
		app.moved()
	})
	await page.keyboard.press("F2")
	await tick(page, FRAME)
	expect(((await page.locator(".namer").boundingBox()) as { x: number }).x).toBeGreaterThanOrEqual(0)
})

test("with reduced motion nothing pops or flows; Space opens the notes like Enter", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" })
	await page.mouse.click(600, 400)
	await page.keyboard.type("Calm")
	await page.keyboard.press("Enter")
	await tick(page, FRAME) // a frame drawn
	expect(await page.evaluate(() => [window.think.app.born.size, window.think.app.fx.length])).toEqual([0, 0])
	await expect(page.locator("#hint")).toBeHidden()
	await page.keyboard.press("Enter") // the sheet
	await page.getByRole("button", { name: "Edit notes" }).focus()
	await page.keyboard.press(" ")
	await expect(page.getByRole("textbox", { name: "Notes" })).toBeFocused()
})

test("with reduced motion the layout settles out of sight: a node is drawn where it was, then where it rests", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" })
	const [a] = await place(page, [
		[300, 400],
		[1000, 400],
	])
	await settle(page)
	await page.evaluate((a) => {
		const { app, renderer } = window.think
		const draw = renderer.draw.bind(renderer)
		const seen = new Set<number>()
		Object.assign(window, { seen })
		renderer.draw = (t: number) => {
			seen.add(Math.round(app.g.x[a]))
			draw(t)
		}
	}, a)
	const from = await page.evaluate((a) => Math.round(window.think.app.g.x[a]), a)
	await page.keyboard.press("Control+a")
	await page.keyboard.press("l")
	await settle(page)
	const seen = await page.evaluate(() => [...(window as unknown as { seen: Set<number> }).seen])
	const to = await page.evaluate((a) => Math.round(window.think.app.g.x[a]), a)
	expect(Math.abs(to - from)).toBeGreaterThan(100) // it did move
	expect(seen.filter((x) => x !== from && x !== to)).toEqual([])
})

test("? opens and closes the help", async ({ page }) => {
	await page.locator("#canvas").focus()
	await page.keyboard.press("?")
	await expect(page.locator("#help")).toBeVisible()
	await expect(page.locator("#help-close")).toBeFocused() // read on, or close at once
	await page.keyboard.press("?")
	await expect(page.locator("#help")).toBeHidden()
	// a key for the canvas closes it first, and does nothing unseen behind it
	await page.keyboard.press("?")
	await page.keyboard.press("n")
	await expect(page.locator("#help")).toBeHidden()
	expect((await state(page)).nodes).toEqual([])
})

test("the help takes keys that work it, and Escape from anywhere closes it", async ({ page }) => {
	await page.keyboard.press("n")
	await page.keyboard.type("A")
	await page.keyboard.press("Enter")
	await page.locator("#canvas").focus()
	await page.keyboard.press("?")
	const before = await state(page)
	for (const k of ["ArrowDown", "PageDown", "Delete", "Home", "F2", "Control+z"]) {
		await page.keyboard.press(k)
		expect(await state(page), k).toEqual(before)
	}
	await expect(page.locator("#help")).toBeVisible() // reading on: it stays, and nothing happens behind it
	await expect(page.locator("#help-close")).toBeFocused()
	await page.keyboard.press("Escape")
	await expect(page.locator("#help")).toBeHidden()
	// its own button, from the keyboard, closes it
	await page.locator("#help-btn").focus()
	await page.keyboard.press("?")
	await page.locator("#help-btn").focus()
	await page.keyboard.press("Enter")
	await expect(page.locator("#help")).toBeHidden()
	// ? closes it from anywhere, even over an untitled node that ? would otherwise start naming
	await page.keyboard.press("n")
	await page.locator("#help-btn").click()
	await page.evaluate(() => (document.activeElement as HTMLElement).blur())
	await page.keyboard.press("?")
	await expect(page.locator("#help")).toBeHidden()
	await expect(page.locator(".namer")).toBeHidden()
	await page.keyboard.press("Escape")
	// opened while typing in a field, Escape closes it there too, the field left as it was
	await page.keyboard.press("Control+f") // at once: the closed card has none of it
	await expect(page.locator(".find input")).toBeFocused()
	await page.evaluate(() => {
		;(document.getElementById("help") as HTMLElement).hidden = false
	})
	await page.keyboard.press("Escape")
	await expect(page.locator("#help")).toBeHidden()
	await expect(page.locator(".find")).toBeVisible()
})

test("with reduced motion the view still follows a name growing off screen", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" })
	const w = page.viewportSize()?.width ?? 0
	await page.mouse.click(w - 100, 400)
	await page.keyboard.insertText("A name long enough to run well past the right edge of the screen")
	await settle(page)
	const right = await page.evaluate(() => {
		const { app, renderer: r } = window.think
		const i = [...app.selNodes][0]
		return (app.g.x[i] + app.g.hw[i] - app.view.x) * app.view.z + r.w / 2
	})
	expect(right).toBeLessThanOrEqual(w)
})

test("until the saved canvas is in, the canvas takes no keys or clicks: they would be lost", async ({
	page,
}) => {
	await page.evaluate(() => {
		window.think.app.ready = false
	})
	await page.keyboard.press("n")
	await page.mouse.click(600, 400)
	expect((await state(page)).nodes).toEqual([])
	await page.evaluate(() => {
		window.think.app.ready = true
	})
	await page.keyboard.press("n")
	expect((await state(page)).nodes).toHaveLength(1)
})

test("names with figures are drawn whole in the pill sized for them", async ({ page }) => {
	const names = ["Step 1", "v1.0", "Q3 plan", "Billing 31", "Weekend trip 2026"]
	for (const t of names) {
		await page.keyboard.press("n")
		await page.keyboard.type(t)
		await page.keyboard.press("Enter")
	}
	await settle(page)
	const drawn = await page.evaluate(() => {
		const { app, renderer } = window.think
		const labels = (renderer as unknown as { labels: { text: string }[] }).labels
		const out: string[] = []
		for (let i = 0; i < app.g.nodeEnd; i++) if (app.g.alive(i)) out.push(labels[i]?.text)
		return out
	})
	expect(drawn).toEqual(names)
})

test("a store that stalls never costs the saved canvas", async ({ page, context }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"])
	await place(page, [
		[400, 300],
		[700, 300],
	])
	await page.locator("#share").click()
	await expect(page.locator("#toast")).toContainText("Link copied")
	const url = await page.evaluate(() => navigator.clipboard.readText())
	await place(page, [[1000, 600]])
	await saved(page) // 3 nodes kept
	await page.goto(url)
	await ready(page)
	await expect(page.locator("#banner")).toBeVisible()
	// from here on, the store does not answer
	await page.evaluate(() => {
		IDBObjectStore.prototype.get = () => ({}) as IDBRequest
	})
	await page.getByRole("button", { name: "Back to mine" }).click()
	await tick(page, STORE_PATIENCE, { stuck: true }) // as long as the app waits for a store
	// said, and still on the shared canvas, under its link: nothing pretends to be yours
	await expect(page.locator("#toast")).toContainText("not answering")
	await expect(page.locator("#banner")).toBeVisible()
	expect(page.url()).toBe(url)
	await page.getByRole("button", { name: "Keep" }).click() // nor kept over it
	await tick(page, STORE_PATIENCE, { stuck: true })
	await page.mouse.click(600, 650) // whatever happens here
	await tick(page, SAVE_DELAY, { stuck: true })
	await page.goto("/")
	await page.reload()
	await ready(page)
	await tick(page, FRAME)
	expect((await state(page)).nodes).toHaveLength(3)
})

test("a store that does not answer at the start is not waited for, nor written to", async ({ page }) => {
	await place(page, [[400, 300]])
	await saved(page)
	await page.addInitScript(() => {
		IDBObjectStore.prototype.get = () => ({}) as IDBRequest
	})
	await page.reload()
	await ready(page, { stuck: true })
	await expect(page.locator("#toast")).toContainText("not answering")
	await place(page, [
		[600, 400],
		[800, 400],
	])
	await tick(page, SAVE_DELAY, { stuck: true })
	const kept = await page.evaluate(
		() =>
			new Promise((done) => {
				const r = indexedDB.open("keyval-store")
				r.onsuccess = () => {
					const q = r.result.transaction("keyval").objectStore("keyval").getAll()
					q.onsuccess = () => done(q.result)
				}
			}),
	)
	expect((kept as { nodes: unknown[] }[]).map((d) => d.nodes.length)).toEqual([1]) // as it was
})

test("a save that failed is tried again when the page is left", async ({ page }) => {
	await page.evaluate(() => {
		const w = window as unknown as { put: typeof IDBObjectStore.prototype.put }
		w.put = IDBObjectStore.prototype.put
		IDBObjectStore.prototype.put = () => {
			throw new DOMException("full", "QuotaExceededError")
		}
	})
	await place(page, [[400, 300]])
	await saved(page)
	await expect(page.locator("#toast")).toContainText("not keeping")
	await tick(page, VIEW_SAVE_EVERY) // every save meanwhile fails too
	await page.evaluate(() => {
		IDBObjectStore.prototype.put = (window as unknown as { put: typeof IDBObjectStore.prototype.put }).put
		dispatchEvent(new Event("pagehide")) // the store is back: leaving saves
	})
	await tick(page, FRAME)
	await page.reload()
	await ready(page)
	await tick(page, FRAME)
	expect((await state(page)).nodes).toHaveLength(1)
})
