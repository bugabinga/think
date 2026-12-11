import { expect, type Page } from "@playwright/test"

declare global {
	interface Window {
		think: { app: import("../src/app").App; renderer: import("../src/view/render").Renderer }
	}
}

export async function open(page: Page) {
	const errors: string[] = []
	page.on("pageerror", (e) => errors.push(e.message))
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text())
	})
	await page.goto("/")
	await page.waitForFunction(() => window.think?.app.ready) // the saved canvas is in
	return errors
}

export const state = (page: Page) =>
	page.evaluate(() => {
		const { g, selNodes, selLinks, view } = window.think.app
		const nodes: number[] = []
		for (let i = 0; i < g.nodeEnd; i++) if (g.alive(i)) nodes.push(i)
		const links: [number, number, number][] = []
		for (let e = 0; e < g.linkEnd; e++) if (g.linkAlive[e]) links.push([g.a[e], g.b[e], g.type[e]])
		return { nodes, links, sel: [...selNodes], selLinks: [...selLinks], view: { ...view } }
	})

/** A node's position on screen. */
export const at = (page: Page, i: number) =>
	page.evaluate((i) => {
		const { app, renderer: r } = window.think
		const v = app.view
		return { x: (app.g.x[i] - v.x) * v.z + r.w / 2, y: (app.g.y[i] - v.y) * v.z + r.h / 2 }
	}, i)

export async function drag(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
	steps = 20,
	delay = 16,
) {
	const m = page.mouse
	await m.move(from.x, from.y)
	await m.down()
	for (let k = 1; k <= steps; k++) {
		await m.move(from.x + ((to.x - from.x) * k) / steps, from.y + ((to.y - from.y) * k) / steps)
		await page.waitForTimeout(delay)
	}
	await m.up()
	await page.waitForTimeout(150)
}

/** Waits until the simulation sleeps: fast-forwarded, as the app does under reduced motion. */
export async function settle(page: Page) {
	const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)
	await page.emulateMedia({ reducedMotion: "reduce" })
	await page.waitForFunction(() => !window.think.app.awake, undefined, { timeout: 30_000 })
	if (!reduced) await page.emulateMedia({ reducedMotion: null })
}

/** Places nodes by clicking empty canvas; returns their ids. */
export async function place(page: Page, points: [number, number][]) {
	const before = (await state(page)).nodes.length
	for (const [x, y] of points) {
		const n = (await state(page)).nodes.length
		await page.mouse.click(x, y)
		// a click with a chosen selection only deselects
		if ((await state(page)).nodes.length === n) await page.mouse.click(x, y)
	}
	const s = await state(page)
	expect(s.nodes.length).toBe(before + points.length)
	return s.nodes.slice(before)
}

/** Links `a` to `b` by dragging a next to b. */
export async function link(page: Page, a: number, b: number) {
	await settle(page)
	const pa = await at(page, a)
	const pb = await at(page, b)
	const dx = pa.x - pb.x
	const dy = pa.y - pb.y
	const d = Math.hypot(dx, dy) || 1
	await drag(page, pa, { x: pb.x + (dx / d) * 70, y: pb.y + (dy / d) * 70 })
}
