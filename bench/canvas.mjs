// node bench/canvas.mjs <production URL> [comparison URL]
// One warmup then seven fresh-context samples; alternate build order within each pair.
import assert from "node:assert/strict"
import { chromium } from "@playwright/test"

const urls = process.argv.slice(2)
assert.ok(urls.length === 1 || urls.length === 2, "pass one or two running production build URLs")
const browser = await chromium.launch()

async function sample(url, n, m) {
	const page = await browser.newPage({
		viewport: { width: 1000, height: 700 },
		reducedMotion: "no-preference",
	})
	const errors = []
	page.on("pageerror", (e) => errors.push(e.message))
	try {
		await page.goto(url)
		await page.waitForFunction(() => window.think?.app.ready)
		await page.evaluate(
			([n, m]) => {
				const { app, renderer } = window.think
				// Grab node 0 at the edge of a linked grid; 2 is the free drop target.
				const coords = [
					[-220, 0],
					[-290, -130],
					[-70, 0],
				]
				const links = [[0, 1, 0]]
				for (let i = 0; i < 8; i++) {
					const j = coords.length
					coords.push([40, -100 + i * 26], [240, -100 + i * 26])
					links.push([j, j + 1, i % 4])
				}
				const start = coords.length,
					width = Math.ceil(Math.sqrt(n))
				links.push([1, start, 0])
				for (let i = start; i < n; i++)
					coords.push([-400 + ((i - start) % width) * 120, -260 - Math.floor((i - start) / width) * 120])
				for (const d of [1, width, width + 1, width - 1, 2])
					for (let i = start; i + d < n && links.length < m; i++) links.push([i, i + d, (i + d) % 4])
				const doc = {
					v: 1,
					nodes: coords.map(([x, y], i) => [i, x, y, 0, 0, `n${i}`]),
					links,
					view: { x: 0, y: 0, z: 1 },
				}
				const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
				let phase = ""
				const ms = {}
				window.probe = {
					async start(name) {
						phase = ""
						app.replace(doc)
						app.awake = false
						app.history.clear()
						app.fx.length = app.trail.length = 0
						app.emit(false)
						if (app.g.nodeCount !== n || app.g.linkCount !== m) throw Error("fixture cardinality")
						await frame()
						await frame()
						phase = name
					},
					async end() {
						await frame()
						phase = ""
					},
					ms,
				}
				for (const event of ["pointerdown", "pointermove", "pointerup"]) {
					let start
					renderer.canvas.addEventListener(
						event,
						() => {
							start = performance.now()
						},
						true,
					)
					renderer.canvas.addEventListener(event, () => {
						if (!phase) return
						const key = `${phase}.${event}`,
							t = start
						ms[key] = Math.max(ms[key] ?? 0, performance.now() - t)
						// Worst event dispatch start to next rAF after the app frame; not display scanout.
						requestAnimationFrame(() => {
							ms[`${key}.frame`] = Math.max(ms[`${key}.frame`] ?? 0, performance.now() - t)
						})
					})
				}
				for (const [owner, key] of [
					[app.sim, "step"],
					[renderer, "draw"],
				]) {
					const run = owner[key]
					owner[key] = function (...args) {
						const t = performance.now()
						const result = run.apply(this, args)
						if (phase) ms[`${phase}.${key}`] = Math.max(ms[`${phase}.${key}`] ?? 0, performance.now() - t)
						return result
					}
				}
			},
			[n, m],
		)
		const start = (name) => page.evaluate((name) => window.probe.start(name), name)
		const end = () => page.evaluate(() => window.probe.end())
		const mouse = page.mouse
		await start("drag")
		await mouse.move(280, 350)
		await mouse.down()
		await mouse.move(430, 350, { steps: 8 })
		await mouse.up()
		await end()
		assert.ok(
			await page.evaluate((m) => {
				const { g } = window.think.app
				return g.linkCount === m + 1 && g.linkBetween(0, 1) >= 0 && g.linkBetween(0, 2) >= 0
			}, m),
			"linked drop without tearing",
		)
		await start("cut")
		await mouse.move(640, 210)
		await mouse.down()
		await mouse.move(640, 490)
		await mouse.up()
		await end()
		assert.ok(
			await page.evaluate((m) => {
				const { g } = window.think.app
				return (
					g.linkCount === m - 8 &&
					Array.from({ length: 8 }, (_, i) => g.linkBetween(3 + 2 * i, 4 + 2 * i)).every((e) => e < 0)
				)
			}, m),
			"blade cut all eight crossed links",
		)
		await page.keyboard.press("Control+z")
		assert.equal(await page.evaluate(() => window.think.app.g.linkCount), m)
		await start("place")
		await mouse.click(200, 190)
		await end()
		assert.equal(await page.evaluate(() => window.think.app.g.nodeCount), n + 1)
		assert.deepEqual(errors, [])
		const result = await page.evaluate(() => window.probe.ms)
		for (const phase of ["drag", "cut", "place"])
			for (const event of ["pointerdown", "pointermove", "pointerup"]) {
				assert.ok(Number.isFinite(result[`${phase}.${event}.frame`]), `missing ${phase} ${event} frame`)
			}
		return result
	} finally {
		await page.close()
	}
}
try {
	console.log("Chromium", browser.version(), "median of per-gesture maxima, ms")
	for (const [n, m] of [
		[2000, 3905],
		[9999, 39999],
	]) {
		const rows = new Map(urls.map((url) => [url, []]))
		for (let i = 0; i < 8; i++)
			for (const url of i % 2 ? urls.toReversed() : urls) {
				const row = await sample(url, n, m)
				if (i) rows.get(url).push(row)
			}
		for (const [url, samples] of rows)
			console.log(
				n,
				m,
				url,
				Object.fromEntries(
					Object.keys(samples[0]).map((k) => [
						k,
						samples
							.map((s) => s[k] ?? 0)
							.sort((a, b) => a - b)[3]
							.toFixed(2),
					]),
				),
			)
	}
} finally {
	await browser.close()
}
