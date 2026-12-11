import { expect, test } from "@playwright/test"
import type { Doc } from "../src/core/doc"
import { open } from "./helpers"

test.use({ viewport: { width: 720, height: 480 }, deviceScaleFactor: 2, reducedMotion: "reduce" })

test("production canvas keeps a readable selected callout through crowding and zoom", async ({ page }) => {
	await open(page)
	const frames = await page.evaluate(() => {
		const { app, renderer: r } = window.think
		const ctx = r.canvas.getContext("2d")
		if (!ctx) throw Error("missing production canvas context")
		const drawText = ctx.fillText
		const drawn: { text: string; x: number; y: number; size: number }[] = []
		ctx.fillText = function (text, x, y, maxWidth) {
			const m = this.getTransform()
			if (text.startsWith("Relation"))
				drawn.push({
					text,
					x: (m.a * x + m.e) / r.dpr,
					y: (m.d * y + m.f) / r.dpr,
					size: (m.a * Number.parseFloat(this.font.split("px")[0].split(" ").at(-1) ?? "")) / r.dpr,
				})
			drawText.call(this, text, x, y, maxWidth)
		}
		const render = () => {
			drawn.length = 0
			r.draw(0)
			return drawn.slice()
		}
		const doc: Doc = {
			v: 1,
			nodes: [
				[0, -1800, 0, 0, 4],
				[1, 200, 0, 0, 4],
			],
			links: [[0, 1, 0, "Relation crossing viewport"]],
			view: { x: 0, y: 0, z: 1 },
		}
		app.replace(doc)
		const partial = render()
		app.view.x += 8
		const panned = render()
		app.view.z = 0.6
		const distant = render()

		doc.nodes = [
			[0, -270, 0, 0, 4],
			[1, 270, 0, 0, 4],
			[2, -290, 6, 0, 4],
			[3, 290, 6, 0, 4],
		]
		doc.links = [
			[0, 1, 0, "Relation primary"],
			[2, 3, 3, "Relation secondary"],
		]
		for (let x = -300; x <= 300; x += 50) doc.nodes.push([doc.nodes.length, x, 0, 4, 2, "Wide obstacle node"])
		app.replace(doc)
		const crowded = render()
		app.select([10], [0, 1]) // a named node also paints a far label at the zoom floor
		const selected = [0.08, 0.3, 1, 4].map((z) => {
			app.view.z = z
			return render()
		})
		return { partial, panned, distant, crowded, selected }
	})

	expect(frames.partial.map(({ text }) => text)).toEqual(["Relation crossing viewport"])
	expect(frames.panned[0].x).toBeCloseTo(frames.partial[0].x - 8)
	expect(frames.panned[0].y).toBeCloseTo(frames.partial[0].y)
	expect(frames.distant).toEqual([])
	expect(frames.crowded).toEqual([])
	for (const frame of frames.selected) {
		const primary = frame.at(-1)
		expect(primary?.text).toBe("Relation primary")
		expect(primary?.size).toBeCloseTo(14)
		expect(primary?.x).toBeGreaterThan(30)
		expect(primary?.x).toBeLessThan(690)
		expect(primary?.y).toBeGreaterThan(10)
		expect(primary?.y).toBeLessThan(470)
	}
})
