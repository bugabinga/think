import { expect, type Page } from "@playwright/test"

declare global {
	interface Window {
		think: { app: import("../src/app").App; renderer: import("../src/view/render").Renderer }
	}
}

const START = Date.parse("2026-01-01T00:00:00Z")

/**
 * Opens the app on a clock of the test's own: time in the page (timers, frames, the layout, pointer
 * speed) moves only with `tick`, the same on any machine, and as fast as the page can compute it.
 */
export async function open(page: Page) {
	const errors: string[] = []
	page.on("pageerror", (e) => errors.push(e.message))
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text())
	})
	await page.clock.install({ time: START })
	await page.clock.pauseAt(START + 1000) // from the very first timer on, time is the test's
	await page.goto("/")
	await ready(page)
	return errors
}

/** Runs the page's clock until the saved canvas is in: after a load or reload. */
export async function ready(page: Page) {
	const isReady = () => page.evaluate(() => !!window.think?.app.ready).catch(() => false) // mid-load
	await page.evaluate(() => document.fonts.ready) // real I/O: in before the app's own wait for it runs out
	for (let k = 0; k < 100 && !(await isReady()); k++) await tick(page, 100)
	expect(await isReady()).toBe(true)
}

/** Lets `ms` of page time pass, timers and frames firing as they come. */
export const tick = (page: Page, ms: number) => page.clock.runFor(ms)

/** Polls `read` as page time passes, 100 ms of it a try: for what follows timers and real I/O both. */
export const poll = <T>(page: Page, read: () => Promise<T>) =>
	expect.poll(async () => {
		await tick(page, 100)
		return read()
	})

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
		await tick(page, delay) // the pointer's speed: so many px in so many ms, whatever the machine
	}
	await m.up()
	await tick(page, 150)
}

/**
 * Runs the page's clock until the simulation sleeps (at most a minute of it). Under reduced motion, as
 * the app does then, it settles out of sight: the same layout, without drawing every frame of the way.
 */
export async function settle(page: Page) {
	const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)
	await page.emulateMedia({ reducedMotion: "reduce" })
	for (let k = 0; k < 120 && (await page.evaluate(() => window.think.app.awake)); k++) await tick(page, 500)
	if (!reduced) await page.emulateMedia({ reducedMotion: null })
	expect(await page.evaluate(() => window.think.app.awake), "settled within a minute").toBe(false)
	await page.evaluate(() => document.fonts.ready) // fonts still loading (real I/O) are in, then
	await tick(page, 16) // drawn at rest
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
