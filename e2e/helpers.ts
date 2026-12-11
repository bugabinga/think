import { type BrowserContext, expect, type Page } from "@playwright/test"
import { SAVE_DELAY } from "../src/timing"

declare global {
	interface Window {
		think: {
			app: import("../src/app").App
			renderer: import("../src/view/render").Renderer
			quiet: () => Promise<void>
		}
	}
}

/** One frame of page time. */
export const FRAME = 16
const START = Date.parse("2026-01-01T00:00:00Z")
/** Real time any I/O may take before the test calls it stuck: a failure, never a wait. */
const IO_LIMIT = 10_000

/**
 * Opens the app on a clock of the test's own. Time in the page (timers, frames, the layout, pointer
 * speed) moves only with `tick`, and after each tick all I/O it set off (storage, the network, code and
 * fonts loading) is done: the page is in one exact state, the same on any machine.
 */
export async function open(page: Page) {
	const errors: string[] = []
	page.on("pageerror", (e) => errors.push(e.message))
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text())
	})
	await clock(page.context())
	await page.goto("/")
	await ready(page)
	return errors
}

/** Tabs (pages of one context) share one clock: it is set up once, with the counts tabs keep of each other. */
const clocked = new WeakSet<BrowserContext>()
async function clock(context: BrowserContext) {
	if (clocked.has(context)) return
	clocked.add(context)
	await context.clock.install({ time: START })
	await context.clock.pauseAt(START + 1000) // from the very first timer on, time is the test's
	await context.addInitScript(() => {
		const w = window as unknown as { posted: number; heard: number }
		w.posted = w.heard = 0
		const post = BroadcastChannel.prototype.postMessage
		BroadcastChannel.prototype.postMessage = function (message) {
			w.posted++ // what this tab told the others
			return post.call(this, message)
		}
		addEventListener("think:heard", () => w.heard++) // what it took up from them
	})
}

/** Options for a page whose store was made to hang: its I/O is never done, so nothing waits for it. */
type Stuck = { stuck?: boolean }

/** Runs the page's clock, a frame at a time, until the saved canvas is in: after a load or reload. */
export async function ready(page: Page, opts: Stuck = {}) {
	const isReady = () => page.evaluate(() => !!window.think?.app.ready).catch(() => false) // mid-load
	for (let k = 0; k < 1000 && !(await isReady()); k++) await tick(page, FRAME, opts)
	expect(await isReady(), "ready within 16 s of page time").toBe(true)
}

/**
 * Lets `ms` of page time pass in every tab (they share a clock), timers and frames firing as they come;
 * then waits until no tab has I/O in flight.
 */
export async function tick(page: Page, ms: number, { stuck = false }: Stuck = {}) {
	await page.context().clock.runFor(ms)
	if (!stuck) for (const p of page.context().pages()) await quiet(p)
}

/** Waits for `work` in the page, failing (never waiting longer) if it takes over IO_LIMIT of real time. */
async function within<T>(work: Promise<T>, what: string) {
	let limit: ReturnType<typeof setTimeout> | undefined
	const late = new Promise<never>((_, fail) => {
		limit = setTimeout(() => fail(new Error(`${what} after ${IO_LIMIT / 1000} s: stuck`)), IO_LIMIT)
	})
	return Promise.race([work, late]).finally(() => clearTimeout(limit))
}

/** Waits until the page has no I/O in flight: by its own count, not by time. */
const quiet = (page: Page) =>
	within(
		page.evaluate(() => window.think?.quiet()).catch(() => {}),
		"I/O still in flight",
	) // mid-load: none yet

/** Long enough for a change to be saved. */
export const saved = (page: Page) => tick(page, SAVE_DELAY)

const count = (page: Page, what: "posted" | "heard") =>
	page.evaluate((what) => (window as unknown as Record<string, number>)[what], what)

/**
 * Does `work` (in other tabs), then waits until the page has taken up every save they told it of
 * meanwhile, and is quiet again: by counting what they sent and what it heard, never by time.
 */
export async function hearing(page: Page, work: () => Promise<unknown>) {
	const others = page
		.context()
		.pages()
		.filter((p) => p !== page)
	const sum = async () =>
		(await Promise.all(others.map((p) => count(p, "posted")))).reduce((a, b) => a + b, 0)
	const sent = -(await sum())
	const heard = await count(page, "heard")
	await work()
	const expected = heard + sent + (await sum())
	await within(
		page.evaluate(
			(expected) =>
				new Promise<void>((done) => {
					const w = window as unknown as { heard: number }
					const check = () =>
						w.heard >= expected ? done() : addEventListener("think:heard", check, { once: true })
					check()
				}).then(() => window.think.quiet()),
			expected,
		),
		"a save from another tab still unheard",
	)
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
		await tick(page, delay) // the pointer's speed: so many px in so many ms, whatever the machine
	}
	await m.up()
	await tick(page, FRAME)
}

/**
 * Runs the page's clock until the simulation sleeps (at most a minute of it). Under reduced motion, as
 * the app does then, it settles out of sight: the same layout, without drawing every frame of the way.
 */
export async function settle(page: Page) {
	const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)
	await page.emulateMedia({ reducedMotion: "reduce" })
	for (let k = 0; k < 120 && (await page.evaluate(() => window.think.app.awake)); k++)
		await tick(page, 30 * FRAME)
	if (!reduced) await page.emulateMedia({ reducedMotion: null })
	expect(await page.evaluate(() => window.think.app.awake), "settled within a minute").toBe(false)
	await tick(page, FRAME) // drawn at rest
}

/** Places nodes by clicking empty canvas; returns their ids. */
export async function place(page: Page, points: [number, number][]) {
	const ids: number[] = []
	for (const [x, y] of points) {
		const before = await state(page)
		if (before.sel.length || before.selLinks.length) await page.mouse.click(x, y)
		await page.mouse.click(x, y)
		const after = await state(page)
		expect(after.nodes.length).toBe(before.nodes.length + 1)
		expect(after.sel).toHaveLength(1)
		ids.push(after.sel[0])
	}
	return ids
}

/** Edits the selected node's title through its sheet and returns to the canvas. */
export async function titleNode(page: Page, title: string) {
	await page.keyboard.press("Enter")
	const field = page.getByRole("textbox", { name: "Title" })
	await expect(field).toBeFocused()
	await field.fill(title)
	await field.press("Escape")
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
