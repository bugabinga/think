import { expect, test } from "@playwright/test"
import { open, state } from "./helpers"

test("touch: tap places, long-press selects, two fingers pinch-zoom", async ({ page }) => {
	const errors = await open(page)
	await page.touchscreen.tap(200, 300)
	await page.touchscreen.tap(200, 500)
	expect((await state(page)).nodes).toHaveLength(2)
	const cdp = await page.context().newCDPSession(page)
	const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][]) =>
		cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
	await touch("touchStart", [[200, 300]])
	await page.waitForTimeout(600)
	await touch("touchEnd", [])
	expect((await state(page)).sel).toHaveLength(1)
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
	await expect(page.getByRole("button", { name: "Keep as mine" })).toBeInViewport()
})
