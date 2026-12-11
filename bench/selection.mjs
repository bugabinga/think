// Part of the fitted benchmark: real clicks and middle pans, on a warmed resting canvas.
import assert from "node:assert/strict"

export async function selection(page, times) {
	const [x, y] = await page.evaluate(() => {
		const { app, renderer: r } = window.think
		const capture = () => {
			const t = performance.now()
			window.inputAck = new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t))),
			)
			window.inputStart = t
		}
		const bindings = new AbortController()
		const { signal } = bindings
		window.stopTiming = () => bindings.abort()
		for (const event of ["pointermove", "pointerup"])
			r.canvas.addEventListener(event, capture, { capture: true, signal })
		r.canvas.addEventListener(
			"pointermove",
			() => {
				window.handlerTime = performance.now() - window.inputStart
			},
			{ signal },
		)
		window.noteEdit = async (i) => {
			capture()
			app.setNote(0, `note ${i}`)
			return window.inputAck
		}
		return [
			(app.g.x[0] - app.view.x) * app.view.z + r.w / 2,
			(app.g.y[0] - app.view.y) * app.view.z + r.h / 2,
		].map(Math.round)
	})
	await page.mouse.move(x, y)
	let xx = x
	for (let i = 0; i < 21; i++) {
		const label = ["select", "deselect", "note"][i % 3]
		await page.mouse.move(xx + 1, y)
		const hover = await page.evaluate(() => {
			if (window.think.app.hoverNode < 0) throw Error("expected node hover")
			return window.handlerTime
		})
		await page.mouse.move(xx, y)
		let elapsed
		if (label === "note") elapsed = await page.evaluate((i) => window.noteEdit(i), i)
		else {
			if (label === "deselect") await page.keyboard.down("Shift")
			await page.mouse.click(xx, y)
			elapsed = await page.evaluate(() => window.inputAck)
			if (label === "deselect") await page.keyboard.up("Shift")
		}
		const [size, origin] = await page.evaluate(() => [
			window.think.app.selNodes.size,
			window.think.app.view.x,
		])
		assert.equal(size, label === "select" ? 1 : 0)
		await page.mouse.down({ button: "middle" })
		const dx = i % 2 ? -4 : 4
		xx += dx
		await page.mouse.move(xx, y)
		const [pan, moved] = await page.evaluate(async (origin) => {
			const elapsed = await window.inputAck
			const { view } = window.think.app
			return [elapsed, (origin - view.x) * view.z]
		}, origin)
		assert.ok(Math.abs(moved - dx) < 1e-4)
		await page.mouse.up({ button: "middle" })
		if (i >= 3) {
			for (const [key, value] of [
				[label, elapsed],
				[`${label}Pan`, pan],
				["hoverHandler", hover],
			]) {
				times[key] ??= []
				times[key].push(value)
			}
		}
	}
	const cold = await page.evaluate(async () => {
		window.stopTiming()
		const { app } = window.think
		const samples = []
		for (let i = 0; i < 10; i++) {
			// Stationary fresh draw: alternating membership of ordinary links, no simultaneous pan.
			const t = performance.now()
			app.select([], [i % 2 ? 0 : 2])
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
			if (app.dirty || app.awake) throw Error("expected cold frame at rest")
			if (i >= 2) samples.push(performance.now() - t)
		}
		app.select([])
		return samples
	})
	times.cold ??= []
	times.cold.push(...cold)
}
