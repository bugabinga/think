// node bench/fitted.mjs <production URL> [comparison URL]
// Fitted redraw cadence plus real middle-button pans on the same resting graph.
import assert from "node:assert/strict"
import { chromium } from "@playwright/test"
import { selection } from "./selection.mjs"

const urls = process.argv.slice(2)
assert.ok(urls.length === 1 || urls.length === 2, "pass one or two running production build URLs")
const browser = await chromium.launch()
try {
	console.log(
		"Chromium",
		browser.version(),
		"ms: fitted/sweep = frame interval; pointer scenarios = dispatch to second rAF",
	)
	for (const [n, m] of [
		[80, 220],
		[2000, 3905],
		[9999, 39999],
	]) {
		const times = new Map(
			urls.map((url) => [
				url,
				{ fitted: [], sweep: [], pointer: [], wide: [], fractional: [], invalidated: [], partial: [] },
			]),
		)
		for (let run = 0; run < 2; run++)
			for (const url of run ? urls.toReversed() : urls) {
				const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
				try {
					await page.goto(url)
					await page.waitForFunction(() => window.think?.app.ready)
					const frames = await page.evaluate(
						async ([n, m]) => {
							const { app, renderer: r } = window.think
							const w = Math.ceil(Math.sqrt(n * 1.6))
							const nodes = Array.from({ length: n }, (_, i) => [
								i,
								(i % w) * 80,
								Math.floor(i / w) * 80,
								1 + (i % 7),
								4,
								`N${i}`,
							])
							const offsets = [1, w, w + 1, w - 1, 2]
							const links = Array.from({ length: m }, (_, j) => {
								const i = j % n,
									k = Math.floor(j / n)
								return [i, (i + offsets[k]) % n, (i + k) % 4]
							})
							app.replace({ v: 1, nodes, links })
							app.showAll(r.w, r.h)
							app.emit(false)
							const { g, view: v } = app
							if (
								g.nodeCount !== n ||
								g.linkCount !== m ||
								new Set(g.type.subarray(0, m)).size !== 4 ||
								!app.cfg.cloud ||
								!app.sim.sync().groups.length
							)
								throw Error("fixture incomplete")
							for (let i = 0; i < n; i++)
								if (
									(Math.abs(g.x[i] - v.x) + g.radius(i)) * v.z + 128 > r.w / 2 ||
									(Math.abs(g.y[i] - v.y) + g.radius(i)) * v.z > r.h / 2
								)
									throw Error("fixture not fully visible")
							const frame = () => new Promise(requestAnimationFrame)
							let last = await frame()
							const ms = []
							for (let i = 0; i < 16; i++) {
								v.x += (i % 2 ? 1 : -1) / v.z
								app.moved()
								const t = await frame()
								if (app.awake || app.dirty) throw Error("expected finished resting frame")
								if (i >= 4) ms.push(t - last)
								last = t
							}
							return ms
						},
						[n, m],
					)
					const ms = times.get(url)
					ms.fitted.push(...frames)
					if (n >= 2000) await selection(page, ms)
					await page.mouse.move(640, 52)
					await page.mouse.down({ button: "middle" })
					const origin = await page.evaluate(() => window.think.app.view.x)
					// Stream middle-button moves without waiting for individual paints. Count changed frames,
					// not input events: Chromium may coalesce moves when a repaint takes too long.
					await page.evaluate(() => {
						const { app } = window.think
						let x = app.view.x,
							last,
							id
						const intervals = []
						const frame = (t) => {
							if (app.view.x !== x) {
								if (last !== undefined) intervals.push(t - last)
								last = t
								x = app.view.x
							}
							id = requestAnimationFrame(frame)
						}
						id = requestAnimationFrame(frame)
						window.endSweep = () => {
							cancelAnimationFrame(id)
							return intervals
						}
					})
					await page.mouse.move(768, 52, { steps: 8 })
					await page.mouse.move(512, 52, { steps: 16 })
					await page.mouse.move(640, 52, { steps: 8 })
					const sweep = await page.evaluate(async () => {
						await new Promise(requestAnimationFrame)
						return window.endSweep()
					})
					assert.ok(sweep.length > 0, "sweep rendered multiple positions")
					ms.sweep.push(...sweep)
					await page.evaluate(() => {
						window.think.renderer.canvas.addEventListener(
							"pointermove",
							() => {
								const t = performance.now()
								if (window.changeSelection) {
									const { app } = window.think
									app.select([], [app.selLinks.has(0) ? 2 : 0]) // fully invalidate relation ink, without waking physics
								}
								// Give the changed app frame one presentation opportunity (not scanout).
								window.panAck = new Promise((resolve) =>
									requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t))),
								)
							},
							true,
						)
					})
					for (const label of ["pointer", "wide", "fractional", "invalidated", "partial"]) {
						await page.evaluate((label) => {
							window.changeSelection = label === "invalidated"
							if (label === "partial") {
								const { app } = window.think
								app.select([])
								app.view.z *= 2
								app.moved()
							}
						}, label)
						for (let i = 0; i < 10; i++) {
							// Every fractional move changes device-pixel phase. Partial reversals expose unseen geometry.
							const dx =
								label === "pointer"
									? (i + 1) * 4
									: label === "fractional" || label === "invalidated"
										? ((i + 1) % 10) * 1.0625
										: i % 2
											? 0
											: 128
							await page.mouse.move(640 + dx, 52)
							const [elapsed, displacement] = await page.evaluate(async (origin) => {
								const elapsed = await window.panAck
								const { view } = window.think.app
								return [elapsed, (origin - view.x) * view.z]
							}, origin)
							assert.ok(Math.abs(displacement - dx) < 1e-4, "middle drag moved the canvas")
							if (i >= 2) ms[label].push(elapsed)
						}
					}
					await page.mouse.up({ button: "middle" })
				} finally {
					await page.close()
				}
			}
		for (const [url, results] of times)
			for (const [scenario, ms] of Object.entries(results)) {
				ms.sort((a, b) => a - b)
				console.log(n, m, url, scenario, {
					frames: ms.length,
					p50: ms[Math.floor(ms.length * 0.5)].toFixed(1),
					p90: ms[Math.floor(ms.length * 0.9)].toFixed(1),
				})
			}
	}
} finally {
	await browser.close()
}
