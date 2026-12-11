import { expect, test } from "@playwright/test"
import { DOUBLE_TAP } from "../src/timing"
import { at, drag, FRAME, link, open, place, ready, settle, state, tick } from "./helpers"

test.beforeEach(async ({ page }) => {
	const errors = await open(page)
	;(page as unknown as { errors: string[] }).errors = errors
})
test.afterEach(async ({ page }) => {
	expect((page as unknown as { errors: string[] }).errors).toEqual([])
})

test("tap places a node; with a selection, the first tap only deselects", async ({ page }) => {
	await expect(page.locator("#hint")).toHaveClass(/show/)
	const [a] = await place(page, [[600, 400]])
	await expect(page.locator("#hint")).not.toHaveClass(/show/)
	const p = await at(page, a)
	await page.mouse.click(p.x, p.y)
	expect((await state(page)).sel).toEqual([a])
	await page.mouse.click(300, 300)
	expect((await state(page)).nodes).toHaveLength(1)
	expect((await state(page)).sel).toEqual([])
	await page.mouse.click(300, 300)
	expect((await state(page)).nodes).toHaveLength(2)
})

test("fast capture: tap, type a name, tap again for the next idea", async ({ page }) => {
	await page.mouse.click(400, 300)
	await page.keyboard.type("Alpha")
	await page.mouse.click(300, 600) // the sheet is open on the right
	await page.keyboard.type("Beta")
	const s = await state(page)
	expect(s.nodes).toHaveLength(2)
	expect(await page.evaluate(() => [window.think.app.g.title[0], window.think.app.g.title[1]])).toEqual([
		"Alpha",
		"Beta",
	])
	expect(s.sel).toEqual([s.nodes[1]])
	expect(s.view).toEqual({ x: 0, y: 0, z: 1 }) // naming in place: the canvas does not move
	await expect(page.locator("#sheet")).toBeHidden()
})

test("a just placed node drags at once; a click on the selected node renames it", async ({ page }) => {
	await page.mouse.click(400, 300)
	await drag(page, { x: 400, y: 300 }, { x: 600, y: 450 }, 10)
	expect((await state(page)).nodes).toHaveLength(1)
	const p = await at(page, 0)
	expect([Math.round(p.x), Math.round(p.y)]).toEqual([600, 450])
	await page.mouse.click(p.x, p.y)
	await expect(page.locator(".namer")).toBeFocused()
	await page.keyboard.insertText("Pasted Ünï") // as paste or an IME delivers text: no key events
	await page.keyboard.press("Enter")
	expect(await page.evaluate(() => window.think.app.g.title[0])).toBe("Pasted Ünï")
})

test("holding Backspace clears a name but keeps the node; Delete mid-press does nothing", async ({
	page,
}) => {
	await page.mouse.click(400, 300)
	await page.keyboard.type("ab")
	for (let k = 0; k < 6; k++) await page.keyboard.down("Backspace") // held: repeats
	await page.keyboard.up("Backspace")
	expect((await state(page)).nodes).toHaveLength(1)
	await page.keyboard.type("ab")
	for (let k = 0; k < 4; k++) await page.keyboard.press("Backspace") // one too many: still a name field
	expect((await state(page)).nodes).toHaveLength(1)
	await page.keyboard.press("Escape")
	const p = await at(page, 0)
	await page.mouse.move(p.x, p.y)
	await page.mouse.down()
	await page.keyboard.press("Delete")
	await page.mouse.up()
	expect((await state(page)).nodes).toHaveLength(1)
})

test("keyboard only: N places, typing names, arrows move between nodes", async ({ page }) => {
	for (const t of ["One", "Two", "Three"]) {
		await page.keyboard.press("n")
		await page.keyboard.type(t)
		await page.keyboard.press("Enter")
	}
	const titles = () => page.evaluate(() => [...window.think.app.g.title.slice(0, 3)])
	expect(await titles()).toEqual(["One", "Two", "Three"])
	const s = await state(page)
	expect(new Set(s.nodes.map((i) => `${i}`)).size).toBe(3)
	const sel = async () => (await state(page)).sel
	const before = await sel()
	for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) await page.keyboard.press(k)
	expect(await sel()).toHaveLength(1)
	expect(before).toHaveLength(1)
	await page.keyboard.press("Delete")
	expect((await state(page)).nodes).toHaveLength(2)
	// typing on an untitled node names it, even starting with N; Shift+arrows add to the selection, the
	// placed node included; L links it to the node added last
	await page.keyboard.press("n")
	await page.keyboard.press("Enter")
	await page.keyboard.type("nope")
	await page.keyboard.press("Enter")
	expect((await state(page)).nodes).toHaveLength(3)
	expect(await page.evaluate(() => window.think.app.g.title.includes("nope"))).toBe(true)
	await page.keyboard.press("n")
	expect((await state(page)).nodes).toHaveLength(4)
	await page.keyboard.type("Four")
	await page.keyboard.press("Enter")
	for (const k of ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"]) {
		await page.keyboard.press(`Shift+${k}`)
		if ((await sel()).length === 2) break
	}
	expect(await sel()).toHaveLength(2)
	const last = (await sel()).at(-1)
	await page.keyboard.press("l")
	const links = await page.evaluate(() => {
		const g = window.think.app.g
		const out: number[][] = []
		for (let e = 0; e < g.linkEnd; e++) if (g.linkAlive[e]) out.push([g.a[e], g.b[e]])
		return out
	})
	expect(links).toHaveLength(1)
	expect(links[0][1]).toBe(last)
})

test("Escape closes the sheet for good: selecting another node later does not bring it back", async ({
	page,
}) => {
	const [a, b] = await place(page, [
		[300, 300],
		[700, 500],
	])
	await page.keyboard.press("Escape")
	const pa = await at(page, a)
	await page.mouse.dblclick(pa.x, pa.y)
	await expect(page.locator("#sheet")).toBeVisible()
	await page.mouse.click(500, 650) // empty: clears the selection
	await expect(page.locator("#sheet")).toBeHidden()
	const pb = await at(page, b)
	await page.mouse.click(pb.x, pb.y)
	await tick(page, DOUBLE_TAP)
	await expect(page.locator("#sheet")).toBeHidden()
})

test("dragging a node near another previews, then links on drop, inheriting colour once", async ({
	page,
}) => {
	const [a, b] = await place(page, [
		[600, 400],
		[300, 300],
	])
	const pa = await at(page, a)
	await page.mouse.click(pa.x, pa.y)
	await page.locator(".swatch").nth(3).click()
	await page.mouse.click(900, 700) // deselect
	const pb = await at(page, b)
	await page.mouse.move(pb.x, pb.y)
	await page.mouse.down()
	for (let k = 1; k <= 15; k++) {
		await page.mouse.move(pb.x + ((pa.x - 70 - pb.x) * k) / 15, pb.y + ((pa.y - pb.y) * k) / 15)
		await tick(page, FRAME)
	}
	expect(await page.evaluate(() => window.think.app.candidate)).toBe(a)
	await page.mouse.up()
	const s = await state(page)
	expect(s.links).toEqual([[b, a, 0]])
	expect(await page.evaluate((b) => window.think.app.g.color[b], b)).toBe(3)
})

/** Hub with three spokes. */
async function star(page: import("@playwright/test").Page) {
	const [hub, ...spokes] = await place(page, [
		[600, 400],
		[350, 250],
		[850, 250],
		[600, 680],
	])
	for (const s of spokes) await link(page, s, hub)
	await settle(page)
	expect((await state(page)).links).toHaveLength(3)
	return hub
}

test("a drag under 3000 px/s pulls linked nodes along; a faster yank tears the links", async ({ page }) => {
	const hub = await star(page)
	const p = await at(page, hub)
	await drag(page, p, { x: p.x - 400, y: p.y }, 20, FRAME) // at most 1250 px/s
	await settle(page)
	expect((await state(page)).links).toHaveLength(3)
	const q = await at(page, hub)
	await drag(page, q, { x: q.x + 800, y: q.y + 200 }, 4, FRAME) // well over 3000 px/s
	await tick(page, FRAME)
	expect((await state(page)).links).toHaveLength(0)
	await expect(page.locator("#toast")).toContainText("Tore 3 links") // said, with a way back
	await page.locator("#toast .act").click()
	expect((await state(page)).links).toHaveLength(3)
})

test("a blade swipe across empty space cuts the links it crosses; undo restores them", async ({ page }) => {
	const hub = await star(page)
	const p = await at(page, hub)
	await drag(page, { x: p.x - 140, y: p.y - 40 }, { x: p.x + 140, y: p.y - 40 }, 12)
	const s = await state(page)
	expect(s.links.length).toBeLessThan(3)
	await page.keyboard.press("Control+z")
	expect((await state(page)).links).toHaveLength(3)
	await page.keyboard.press("Control+Shift+z")
	expect((await state(page)).links).toEqual(s.links)
})

test("Escape during a blade swipe puts the cut links back", async ({ page }) => {
	const hub = await star(page)
	const p = await at(page, hub)
	await page.mouse.move(p.x - 140, p.y - 40)
	await page.mouse.down()
	await page.mouse.move(p.x + 140, p.y - 40, { steps: 12 })
	expect((await state(page)).links.length).toBeLessThan(3)
	await page.keyboard.press("Escape")
	await page.mouse.up()
	expect((await state(page)).links).toHaveLength(3)
	expect(await page.evaluate(() => window.think.app.history.canRedo)).toBe(false)
})

test("a double click on the selected node opens it", async ({ page }) => {
	const [a] = await place(page, [[500, 300]])
	await page.keyboard.type("Alpha")
	await page.keyboard.press("Enter")
	await tick(page, DOUBLE_TAP) // the click that placed it is long past
	const p = await at(page, a)
	await page.mouse.dblclick(p.x, p.y)
	await expect(page.locator("#sheet")).toBeVisible()
})

test("an unlinked node dropped on the bin is deleted; linked nodes get no bin", async ({ page }) => {
	const [a] = await place(page, [[500, 300]])
	const p = await at(page, a)
	await page.mouse.move(p.x, p.y)
	await page.mouse.down()
	await page.mouse.move(p.x + 20, p.y + 20, { steps: 3 })
	await tick(page, FRAME)
	await expect(page.locator("#trash")).toHaveClass(/show/)
	await page.mouse.move(600, 800 - 64, { steps: 8 })
	await tick(page, FRAME)
	await expect(page.locator("#trash")).toHaveClass(/hot/)
	await page.mouse.up()
	expect((await state(page)).nodes).toHaveLength(0)
	await expect(page.locator("#trash")).not.toHaveClass(/show/)
	// undo brings it back at its original place, in one step
	await page.locator("#undo").click()
	expect((await state(page)).nodes).toEqual([a])
	const hub = await star(page)
	const q = await at(page, hub)
	await page.mouse.move(q.x, q.y)
	await page.mouse.down()
	await page.mouse.move(q.x + 20, q.y, { steps: 3 })
	await expect(page.locator("#trash")).not.toHaveClass(/show/)
	await page.mouse.up()
	// a linked node yanked loose on its way to the bin is not binned
	const s = await state(page)
	const leaf = s.links[0].find((i: number) => i !== hub) as number
	const l = await at(page, leaf)
	await page.mouse.move(l.x, l.y)
	await page.mouse.down()
	await page.mouse.move(600, 800 - 64, { steps: 3 })
	await page.mouse.up()
	expect((await state(page)).nodes).toHaveLength(s.nodes.length)
})

test("drag and link is one undo step", async ({ page }) => {
	const [a, b] = await place(page, [
		[600, 400],
		[300, 300],
	])
	const before = await at(page, b)
	await link(page, b, a)
	expect((await state(page)).links).toHaveLength(1)
	await page.keyboard.press("Control+z")
	expect((await state(page)).links).toHaveLength(0)
	const after = await at(page, b)
	expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(2)
})

test("shift-click selects several; dropping the group near a node links all of them to it", async ({
	page,
}) => {
	const [t, a, b] = await place(page, [
		[700, 400],
		[300, 300],
		[300, 500],
	])
	const pa = await at(page, a)
	const pb = await at(page, b)
	await page.mouse.click(pa.x, pa.y)
	await page.keyboard.down("Shift")
	await page.mouse.click(pb.x, pb.y)
	await page.keyboard.up("Shift")
	expect((await state(page)).sel.sort()).toEqual([a, b].sort())
	const pt = await at(page, t)
	await drag(page, pa, { x: pt.x - 75, y: pt.y - 60 })
	const links = (await state(page)).links.map(([x, y]) => [x, y].sort().join())
	expect(links.sort()).toEqual([[a, t].sort().join(), [b, t].sort().join()].sort())
})

test("Delete removes the selection, Escape clears it, Ctrl+A selects all", async ({ page }) => {
	const [a, b] = await place(page, [
		[400, 400],
		[800, 400],
	])
	await page.keyboard.press("Control+a")
	expect((await state(page)).sel.sort()).toEqual([a, b].sort())
	await page.keyboard.press("Escape")
	expect((await state(page)).sel).toEqual([])
	const p = await at(page, a)
	await page.mouse.click(p.x, p.y)
	await page.keyboard.press("Delete")
	expect((await state(page)).nodes).toEqual([b])
})

test("space-drag pans, the wheel zooms about the cursor", async ({ page }) => {
	const [a] = await place(page, [[600, 400]])
	await page.keyboard.down("Space")
	await drag(page, { x: 600, y: 400 }, { x: 400, y: 300 }, 5)
	await page.keyboard.up("Space")
	const p = await at(page, a)
	expect(p.x).toBeCloseTo(400, 0)
	expect(p.y).toBeCloseTo(300, 0)
	await page.mouse.move(p.x, p.y)
	await page.mouse.wheel(0, -100)
	const s = await state(page)
	expect(s.view.z).toBeGreaterThan(1.1)
	const q = await at(page, a)
	expect(q.x).toBeCloseTo(400, 0)
	expect((await state(page)).nodes).toHaveLength(1)
})

test("the canvas survives a reload", async ({ page }) => {
	const [a, b] = await place(page, [
		[600, 400],
		[300, 300],
	])
	await link(page, b, a)
	await settle(page)
	const before = await state(page)
	await page.evaluate(() => dispatchEvent(new Event("pagehide")))
	await tick(page, FRAME)
	await page.reload()
	await ready(page)
	expect((await state(page)).nodes).toHaveLength(2)
	const after = await state(page)
	expect(after.links).toEqual(before.links)
	expect(after.nodes).toEqual(before.nodes)
})

test("a node linked through a neighbour holds still to be linked to", async ({ page }) => {
	const [c, a, b] = await place(page, [
		[400, 400],
		[600, 400],
		[800, 400],
	])
	await link(page, c, a)
	await link(page, a, b)
	await settle(page)
	const from = await at(page, c)
	const to = await at(page, b)
	// from the moment it is within reach, the target stays exactly where it is until the drop
	const m = page.mouse
	await m.move(from.x, from.y)
	await m.down()
	let held: { x: number; y: number } | null = null
	for (let k = 1; k <= 25; k++) {
		await m.move(from.x + ((to.x - from.x) * k) / 25, from.y + ((to.y - 75 - from.y) * k) / 25)
		await tick(page, FRAME)
		const p = await at(page, b)
		if (held) expect(Math.hypot(p.x - held.x, p.y - held.y)).toBeLessThan(1)
		else if (await page.evaluate((b) => window.think.app.g.flags[b] & 16, b)) held = p // F.Held
	}
	expect(held).not.toBeNull()
	await m.up()
	expect(await page.evaluate(([c, b]) => window.think.app.g.linkBetween(c, b) >= 0, [c, b])).toBe(true)
})

test("when everything is off screen, a button (or Home) brings it back", async ({ page }) => {
	await place(page, [[600, 400]])
	await expect(page.locator("#fit")).toBeHidden()
	await page.evaluate(() => {
		const { app } = window.think
		app.view.x += 5000
		app.dirty = true
	})
	await tick(page, FRAME)
	await expect(page.locator("#fit")).toBeVisible()
	await page.locator("#fit").click()
	await tick(page, FRAME)
	await expect(page.locator("#fit")).toBeHidden()
	await page.evaluate(() => {
		window.think.app.view.y -= 5000
		window.think.app.dirty = true
	})
	await tick(page, FRAME)
	await expect(page.locator("#fit")).toBeVisible()
	await page.keyboard.press("Home")
	await tick(page, FRAME)
	await expect(page.locator("#fit")).toBeHidden()
})

test("zoomed so far out that the canvas is a speck, the button brings it back", async ({ page }) => {
	await place(page, [
		[600, 400],
		[700, 400],
	])
	await page.mouse.move(650, 400)
	for (let k = 0; k < 40 && (await page.evaluate(() => window.think.app.view.z)) > 0.1; k++) {
		await page.mouse.wheel(0, 400)
		await tick(page, FRAME)
	}
	expect(await page.evaluate(() => window.think.app.view.z)).toBeLessThanOrEqual(0.3)
	await expect(page.locator("#fit")).toBeVisible()
	await page.locator("#fit").click()
	await tick(page, FRAME)
	await expect(page.locator("#fit")).toBeHidden()
	// an empty canvas far out has nothing to bring back
	await page.evaluate(() => {
		window.think.app.view.z = 0.1
		window.think.app.dirty = true
	})
	await page.keyboard.press("Control+a")
	await page.keyboard.press("Delete")
	await tick(page, FRAME)
	await expect(page.locator("#fit")).toBeHidden()
})

test("Escape during a drag puts everything back, with nothing to redo", async ({ page }) => {
	const [a] = await place(page, [[600, 400]])
	const p = await at(page, a)
	await page.mouse.move(p.x, p.y)
	await page.mouse.down()
	for (let k = 1; k <= 10; k++) await page.mouse.move(p.x + k * 15, p.y + k * 8)
	await page.keyboard.press("Escape")
	await page.mouse.up()
	const q = await at(page, a)
	expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(2)
	expect(await page.evaluate(() => window.think.app.history.canRedo)).toBe(false)
})

test("a drag called off leaves the settled layout around it as it was", async ({ page }) => {
	await page.evaluate(() => {
		const { app } = window.think
		let seed = 7
		const rnd = () => {
			seed = (seed * 16807) % 2147483647
			return seed / 2147483647
		}
		const ids: number[] = []
		for (let k = 0; k < 160; k++) ids.push(app.addNode(rnd() * 1400 - 700, rnd() * 900 - 450))
		for (let k = 1; k < 160; k++) app.link([ids[k]], ids[Math.floor(rnd() * k)])
		for (let k = 0; k < 40; k++) app.link([ids[Math.floor(rnd() * 160)]], ids[Math.floor(rnd() * 160)])
		app.select([])
		for (let k = 0; k < 1500; k++) app.sim.step(1 / 120) // settled here, at once, not frame by frame
		app.sim.freeze()
		app.awake = false
	})
	const where = () =>
		page.evaluate(() => Array.from(window.think.app.g.x).concat(Array.from(window.think.app.g.y)))
	const before = await where()
	const p = await at(page, 0)
	await page.mouse.move(p.x, p.y)
	await page.mouse.down()
	for (let k = 1; k <= 4; k++) await page.mouse.move(p.x + k * 3, p.y)
	await page.keyboard.press("Escape")
	await page.mouse.up()
	await page.evaluate(() => {
		for (let k = 0; k < 600; k++) window.think.app.sim.step(1 / 120) // whatever it would go on to do
	})
	const after = await where()
	expect(Math.max(...after.map((v, i) => Math.abs(v - before[i])))).toBeLessThan(2)
})

test("double click opens a node; a click that closes the help card creates nothing", async ({ page }) => {
	const [a] = await place(page, [[600, 400]])
	const p = await at(page, a)
	await page.mouse.click(p.x, p.y)
	await page.mouse.click(p.x, p.y)
	await expect(page.locator("#sheet")).toBeVisible()
	await page.keyboard.press("Escape")
	await page.locator("#help-btn").click()
	await expect(page.locator("#help")).toBeVisible()
	await page.mouse.click(900, 600)
	await expect(page.locator("#help")).toBeHidden()
	expect(await page.evaluate(() => window.think.app.g.nodeCount)).toBe(1)
	await page.locator("#help-btn").click()
	await page.keyboard.press("Escape")
	await expect(page.locator("#help")).toBeHidden()
})

test("every delete and blade cut says so, with Undo", async ({ page }) => {
	const hub = await star(page)
	const p = await at(page, hub)
	await page.mouse.move(p.x - 140, p.y - 40)
	await page.mouse.down()
	await page.mouse.move(p.x + 140, p.y - 40, { steps: 12 })
	await page.mouse.up()
	const cut = 3 - (await state(page)).links.length
	expect(cut).toBeGreaterThan(0)
	await expect(page.locator("#toast")).toContainText(`Cut ${cut} link`)
	await page.locator("#toast .act").click()
	expect((await state(page)).links).toHaveLength(3)
	await page.keyboard.press("Control+a")
	await page.keyboard.press("Delete")
	await expect(page.locator("#toast")).toContainText("Deleted 4 nodes and 3 links")
	await page.locator("#toast .act").click()
	expect((await state(page)).nodes).toHaveLength(4)
	// undone another way, the message goes: its Undo would no longer undo it
	await page.keyboard.press("Control+a")
	await page.keyboard.press("Delete")
	await expect(page.locator("#toast")).toHaveClass(/show/)
	await page.keyboard.press("Control+z")
	await expect(page.locator("#toast")).not.toHaveClass(/show/)
	await page.keyboard.press("Control+a")
	await page.keyboard.press("Delete")
	await expect(page.locator("#toast")).toHaveClass(/show/)
	await page.keyboard.press("Escape") // Esc puts it away
	await expect(page.locator("#toast")).not.toHaveClass(/show/)
})

test("an arrow from a new node's empty name moves on without leaving a blank behind", async ({ page }) => {
	const [a] = await place(page, [[400, 400]])
	await page.keyboard.type("Kept")
	await page.keyboard.press("Enter")
	await place(page, [[800, 400]]) // a new node, its name open
	await page.keyboard.press("ArrowLeft")
	const s = await state(page)
	expect(s.nodes).toEqual([a])
	expect(s.sel).toEqual([a])
	await page.keyboard.press("Space") // in an empty name a space does nothing at all
})

test("a group drag links to the node nearest the one in hand", async ({ page }) => {
	const [a, b, c, d] = await place(page, [
		[300, 250],
		[700, 250],
		[300, 600],
		[700, 600],
	])
	await page.keyboard.press("Enter") // keeps the last one, unnamed
	await page.evaluate(
		([a, b]) => {
			const { app } = window.think
			app.select([a, b])
		},
		[a, b],
	)
	const pb = await at(page, b)
	const pd = await at(page, d)
	await drag(page, pb, { x: pd.x, y: pd.y - 75 }, 20, 30)
	const links = (await state(page)).links.map(([x, y]) => [x, y].sort().join())
	expect(links).toContain([b, d].sort().join())
	expect(links).not.toContain([b, c].sort().join())
})

test("the help card closes with its own button", async ({ page }) => {
	await page.locator("#help-btn").click()
	await expect(page.locator("#help")).toBeVisible()
	const box = await page.locator("#help").boundingBox()
	const undo = await page.locator("#undo").boundingBox()
	expect((box?.y ?? 0) > (undo?.y ?? 0) + (undo?.height ?? 0)).toBe(true) // covers no control
	await page.locator("#help-close").click()
	await expect(page.locator("#help")).toBeHidden()
})

test("find selects the matches in names and notes and shows them; Escape goes back", async ({ page }) => {
	for (const t of ["Budget", "Plan", "Budget review"]) {
		await page.keyboard.press("n")
		await page.keyboard.type(t)
		await page.keyboard.press("Enter")
	}
	await page.evaluate(() => window.think.app.setNote(1, "the budget is tight"))
	const before = (await state(page)).sel
	await page.keyboard.press("Control+f")
	await expect(page.locator(".find input")).toBeFocused()
	await page.keyboard.type("budg")
	await expect(page.locator(".find .count")).toHaveText("3")
	const titles = await page.evaluate(() =>
		[...window.think.app.selNodes].map((i) => window.think.app.g.title[i]),
	)
	expect(titles.sort()).toEqual(["Budget", "Budget review", "Plan"])
	// the arrows step through them, one at a time
	const one = () =>
		page.evaluate(() => [...window.think.app.selNodes].map((i) => window.think.app.g.title[i]))
	await page.keyboard.press("ArrowDown")
	await expect(page.locator(".find .count")).toHaveText("1/3")
	const first = await one()
	await page.keyboard.press("ArrowDown")
	await page.keyboard.press("ArrowUp")
	await expect(page.locator(".find .count")).toHaveText("1/3")
	expect(await one()).toEqual(first)
	expect(first).toHaveLength(1)
	await page.keyboard.press("Escape")
	await expect(page.locator(".find")).toBeHidden()
	expect((await state(page)).sel).toEqual(before)
	await page.keyboard.press("/")
	await page.keyboard.type("planz")
	await expect(page.locator(".find .count")).toHaveText("none")
	await page.keyboard.press("Enter") // nothing to keep: the query stays open, to be fixed
	await expect(page.locator(".find input")).toBeFocused()
	await page.keyboard.press("Backspace")
	await page.keyboard.press("Enter")
	expect(
		await page.evaluate(() => [...window.think.app.selNodes].map((i) => window.think.app.g.title[i])),
	).toEqual(["Plan"])
})

test("nudging a node beside another links nothing; closing in on it does", async ({ page }) => {
	const [a, b] = await place(page, [
		[500, 400],
		[610, 400],
	])
	await page.keyboard.press("Enter")
	const pa = await at(page, a)
	await drag(page, pa, { x: pa.x + 22, y: pa.y })
	expect((await state(page)).links).toHaveLength(0)
	// a longer tidying drag in a crowd halves the gap, but stops short of touching: still nothing
	const gap = () =>
		page.evaluate(
			([a, b]) => {
				const g = window.think.app.g
				return Math.hypot(g.x[a] - g.x[b], g.y[a] - g.y[b]) - g.radius(a) - g.radius(b)
			},
			[a, b],
		)
	const g0 = await gap()
	const pa1 = await at(page, a)
	const z = await page.evaluate(() => window.think.app.view.z)
	await drag(page, pa1, { x: pa1.x + Math.min(45, g0 * 0.7 * z), y: pa1.y + 25 })
	expect((await state(page)).links).toHaveLength(0)
	const pa2 = await at(page, a)
	const pb = await at(page, b)
	await drag(page, pa2, { x: pb.x - 40, y: pb.y }, 20, 30) // bumped into its edge: still tidying
	expect((await state(page)).links).toHaveLength(0)
	const pa3 = await at(page, a)
	const pb3 = await at(page, b)
	await drag(page, pa3, pb3, 20, 30) // dropped right onto it
	expect((await state(page)).links).toHaveLength(1)
})
