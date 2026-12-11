// node bench/fitted.mjs <production URL> [comparison URL]
// Real frame cadence on a fitted, resting canvas, independent of input dispatch and simulation cost.
import assert from "node:assert/strict"
import { chromium } from "@playwright/test"

const urls = process.argv.slice(2)
assert.ok(urls.length === 1 || urls.length === 2, "pass one or two running production build URLs")
const browser = await chromium.launch()
try {
	console.log("Chromium", browser.version(), "fitted pan, frame intervals in ms")
	for (const [n, m] of [
		[2000, 3905],
		[9999, 39999],
	]) {
		const times = new Map(urls.map((url) => [url, []]))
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
									(Math.abs(g.x[i] - v.x) + g.radius(i)) * v.z + 1 > r.w / 2 ||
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
					times.get(url).push(...frames)
				} finally {
					await page.close()
				}
			}
		for (const [url, ms] of times) {
			ms.sort((a, b) => a - b)
			console.log(n, m, url, {
				frames: ms.length,
				p50: ms[Math.floor(ms.length * 0.5)].toFixed(1),
				p90: ms[Math.floor(ms.length * 0.9)].toFixed(1),
			})
		}
	}
} finally {
	await browser.close()
}
