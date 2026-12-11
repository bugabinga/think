import { expect, test } from "@playwright/test"
import { DOUBLE_TAP, LONG_PRESS } from "../src/timing"
import { FRAME, open, state, tick } from "./helpers"

test("touch: tap places, long-press selects, two fingers pinch-zoom", async ({ page }) => {
	const errors = await open(page)
	await page.touchscreen.tap(200, 300)
	await page.touchscreen.tap(200, 500)
	expect((await state(page)).sel).toEqual([])
	expect((await state(page)).nodes).toHaveLength(1)
	await page.touchscreen.tap(200, 500)
	expect((await state(page)).nodes).toHaveLength(2)
	const cdp = await page.context().newCDPSession(page)
	const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][]) =>
		cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
	await touch("touchStart", [[200, 300]])
	await tick(page, LONG_PRESS)
	await touch("touchEnd", [])
	expect((await state(page)).sel.sort()).toEqual([0, 1])
	const z0 = (await state(page)).view.z
	await touch("touchStart", [
		[150, 400],
		[250, 400],
	])
	for (let k = 1; k <= 10; k++)
		await touch("touchMove", [
			[150 - k * 8, 400],
			[250 + k * 8, 400],
		])
	await touch("touchEnd", [])
	expect((await state(page)).view.z).toBeGreaterThan(z0 * 1.5)
	expect((await state(page)).nodes).toHaveLength(2)
	expect(errors).toEqual([])
})

test("touch: Help stays reachable with a node selected", async ({ page }) => {
	await open(page)
	await page.touchscreen.tap(200, 300)
	await tick(page, 300)
	await page.getByRole("button", { name: "Gestures" }).tap({ timeout: 2500 })
	await expect(page.locator("#help")).toBeVisible()
	expect((await state(page)).sel).toEqual([0])
})

test("messages fit the phone screen and leave the corner buttons free", async ({ page }) => {
	await open(page)
	await page.evaluate(() => {
		document.getElementById("banner")?.removeAttribute("hidden")
	})
	const banner = await page.locator("#banner").boundingBox()
	const share = await page.locator("#share").boundingBox()
	const width = page.viewportSize()?.width ?? 0
	if (!banner || !share) throw new Error("not laid out")
	expect(banner.x).toBeGreaterThanOrEqual(0)
	expect(banner.x + banner.width).toBeLessThanOrEqual(width)
	expect(banner.y).toBeGreaterThanOrEqual(share.y + share.height)
	await expect(page.locator("#keep")).toBeInViewport()
})

test("touch: selecting a node does not edit; its title is editable in the sheet", async ({ page }) => {
	const errors = await open(page)
	await page.touchscreen.tap(200, 300)
	await page.touchscreen.tap(200, 300)
	await expect(page.getByRole("textbox")).not.toBeVisible()
	await expect(page.locator("#sheet")).toBeHidden()
	await page.touchscreen.tap(200, 300)
	const title = page.getByRole("textbox", { name: "Title" })
	await expect(title).not.toBeFocused()
	await title.tap()
	await page.keyboard.insertText("Idea")
	await page.getByRole("button", { name: "Close", exact: true }).tap()
	expect(await page.evaluate(() => window.think.app.g.title[0])).toBe("Idea")
	expect(errors).toEqual([])
})

test("touch targets are at least 44 px tall: toolbar and message actions", async ({ page }) => {
	const errors = await open(page)
	await page.touchscreen.tap(200, 300)
	await page.touchscreen.tap(200, 500) // deselect
	await page.touchscreen.tap(200, 500) // two nodes, linked: the link tools show
	await page.evaluate(() => {
		const app = window.think.app
		app.link([0], 1)
		app.select([], [0])
	})
	for (const b of await page.locator("#panel .tool").all())
		expect(((await b.boundingBox()) as { height: number }).height).toBeGreaterThanOrEqual(44)
	await page.locator("#panel .danger").tap()
	for (const b of await page.locator(".corner button:visible").all()) {
		const r = (await b.boundingBox()) as { width: number; height: number }
		expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(44)
	}
	const act = page.locator("#toast .act")
	await expect(act).toBeVisible()
	expect(((await act.boundingBox()) as { height: number }).height).toBeGreaterThanOrEqual(44)
	expect(errors).toEqual([])
})

test("a double tap low on the screen opens the sheet showing the notes, with no keyboard", async ({
	page,
}) => {
	const errors = await open(page)
	const h = page.viewportSize()?.height ?? 0
	await page.touchscreen.tap(190, h * 0.7)
	await page.evaluate(() => {
		const app = window.think.app
		app.setNote(app.g.nodeEnd - 1, "# Plan\n\nsome *notes*")
	})
	await tick(page, DOUBLE_TAP)
	await page.touchscreen.tap(190, h * 0.7)
	await page.touchscreen.tap(190, h * 0.7) // the second tap ends where the sheet now is
	await expect(page.locator("#sheet")).toBeVisible()
	await tick(page, FRAME)
	await expect(page.locator("#sheet textarea")).toHaveCount(0)
	await expect(page.locator("#sheet .md h1")).toHaveText("Plan")
	await expect(page.locator("#sheet .title")).not.toBeFocused()
	await expect(page.locator("#panel")).toBeHidden() // under the sheet: not glowing through it
	// pulled down by its header, it goes away
	const head = await page.locator("#sheet header").boundingBox()
	if (!head) throw new Error("no header")
	const cdp = await page.context().newCDPSession(page)
	const touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
		cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] })
	await touch("touchStart", head.y + 20)
	for (let k = 1; k <= 8; k++) await touch("touchMove", head.y + 20 + k * 20)
	await touch("touchEnd")
	await expect(page.locator("#sheet")).toBeHidden()
	expect(errors).toEqual([])
})

test("the sheet, grown with its notes, keeps its node in sight", async ({ page }) => {
	await open(page)
	await page.touchscreen.tap(200, 300)
	await tick(page, DOUBLE_TAP)
	await page.touchscreen.tap(200, 300)
	await page.touchscreen.tap(200, 300)
	await expect(page.locator("#sheet")).toBeVisible()
	await page.locator("#sheet .md").click()
	await page.keyboard.insertText(Array.from({ length: 30 }, (_, k) => `Line ${k}`).join("\n\n"))
	await tick(page, FRAME)
	expect(
		await page.evaluate(() => {
			const { app, renderer: r } = window.think
			const i = [...app.selNodes][0]
			const bottom = (app.g.y[i] + app.g.radius(i) - app.view.y) * app.view.z + r.h / 2
			return bottom < (document.querySelector("#sheet") as HTMLElement).getBoundingClientRect().top
		}),
	).toBe(true)
})

test("the sheet, grown, leaves a view you moved where you put it", async ({ page }) => {
	await open(page)
	await page.touchscreen.tap(200, 300)
	await tick(page, DOUBLE_TAP)
	await page.touchscreen.tap(200, 300)
	await page.touchscreen.tap(200, 300)
	await expect(page.locator("#sheet")).toBeVisible()
	await tick(page, FRAME)
	const y = await page.evaluate(() => {
		const { app } = window.think
		app.view.y += 400 // a pan of yours, away from the node
		app.moved()
		return app.view.y
	})
	await page.locator("#sheet .md").click()
	await page.keyboard.insertText(Array.from({ length: 30 }, (_, k) => `Line ${k}`).join("\n\n"))
	await tick(page, FRAME)
	expect(await page.evaluate(() => window.think.app.view.y)).toBe(y)
})
