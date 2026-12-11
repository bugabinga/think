import { expect, type Page, test } from "@playwright/test"
import type { Doc } from "../src/core/doc"
import type { Renderer } from "../src/view/render"
import { FRAME, open, tick } from "./helpers"

declare global {
	interface Window {
		panBy: (px: number) => void
		checkInk: (label: string, t?: number) => void
	}
}

test.use({ viewport: { width: 720, height: 480 }, deviceScaleFactor: 1.5 })
async function scene(page: Page) {
	await open(page)
	await page.evaluate(() => {
		const { app, renderer: r } = window.think
		// Crowded links at the top; distinct relations below, including one just outside the viewport.
		const doc: Doc = {
			v: 1,
			nodes: [],
			links: [
				[0, 1, 1],
				[1, 2, 2],
				[2, 0, 3],
				[3, 4, 1],
			],
		}
		for (const [x, y] of [
			[-170, 30],
			[160, 40],
			[50, 155],
			[385, 50],
			[420, 145],
		])
			doc.nodes.push([doc.nodes.length, x, y, 0, 4])
		for (let i = 0; i < 48; i++) {
			doc.nodes.push([5 + i, (i % 24) * 22 - 245, -195 + Math.floor(i / 24) * 60, 2, 4])
			for (let j = 0; j < i; j++) doc.links.push([5 + j, 5 + i, ((i + j) % 4) as 0 | 1 | 2 | 3])
		}
		app.replace(doc)
		app.emit(false)
		const native = new (r.constructor as typeof Renderer)(document.createElement("canvas"), app, r.pal)
		const read = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
		if (!read) throw Error("missing pixel readback context")
		const pixels = (source: HTMLCanvasElement) => {
			read.canvas.width = source.width
			read.canvas.height = source.height
			read.fillStyle = "white"
			read.fillRect(0, 0, source.width, source.height)
			read.drawImage(source, 0, 0)
			return read.getImageData(0, 0, source.width, source.height).data
		}
		window.panBy = (px) => {
			app.view.x += px / app.view.z
			app.moved()
			r.draw()
		}
		window.checkInk = (label, t = performance.now()) => {
			r.draw(t)
			native.setPalette(r.pal)
			native.resize()
			native.draw(t) // first frame, no prior pan
			const a = pixels(r.canvas),
				b = pixels(native.canvas)
			if (a.length !== b.length) throw Error(`${label}: backing dimensions`)
			// Allow antialias/compositing rounding, not a missing or stale line.
			let changed = 0
			for (let i = 0; i < a.length; i += 4)
				if (
					Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24
				)
					changed++
			if (changed > 12) throw Error(`${label}: ${changed} pixels differ from fresh drawing`)
		}
		r.draw()
	})
}

test.describe("whole-extent pans", () => {
	test.use({ deviceScaleFactor: 1 })
	test("a large reversal includes previously uncaptured relations", async ({ page }) => {
		await scene(page)
		await page.evaluate(() => {
			const { app, renderer: r } = window.think
			Object.assign(app.view, { x: -664, y: 0, z: 0.5 })
			r.draw()
			window.panBy(4) // right-hand probe is beyond the backing surface
			window.panBy(-app.view.x * app.view.z)
			window.checkInk("whole destination, previously uncaptured relation")
			window.panBy(128)
			window.checkInk("complete ink in both views")
			window.panBy(-127.75)
			window.checkInk("fractional reversal")
		})
	})
})

test("resting pans match fresh frames across interaction, content and display changes", async ({ page }) => {
	await scene(page)
	await page.evaluate(() => {
		const { app } = window.think
		window.panBy(4)
		window.panBy(56)
		window.checkInk("newly visible relation")
		window.panBy(0.25)
		window.checkInk("fractional pixel pan")
		window.panBy(-132)
		window.checkInk("past padding")
		app.hoverLink = 0
		window.checkInk("hover")
		window.panBy(4)
		window.checkInk("animated hover", performance.now() + 160)
		app.toggleLink(0)
		app.toggleNode(2)
		app.setNote(2, "selection and note, same relation layer")
		window.checkInk("selected hovered link, node selection and note")
		app.toggleLink(0)
		window.checkInk("hover remains after deselection")
		app.hoverLink = -1
		app.select([], [1])
		window.checkInk("selected loose link")
		window.panBy(4)
		app.select([2], [2])
		app.setNote(2, "same selection size, different relation")
		window.checkInk("replaced link selection then edited a note before drawing")
		window.panBy(4)
		app.select([])
		window.checkInk("selection cleared")
		window.panBy(4)
		app.commit()
		app.cut(0)
		window.checkInk("cut")
		app.undo()
		window.checkInk("undo")
		app.awake = false
		app.sim.freeze()
		window.panBy(4)
		app.setTitle(1, "target with a wider rim")
		app.sim.freeze()
		app.awake = false // no intervening step or draw
		app.setNote(1, "later overlay must not cancel the geometry change")
		window.checkInk("new arrow tip and label")
		app.awake = false
		app.sim.freeze()
		window.panBy(4)
		// Layout can advance without an intervening draw under reduced motion.
		app.wake([0])
		for (let i = 0; i < 20; i++) app.sim.step(1 / 120)
		app.sim.freeze()
		app.awake = false
		window.checkInk("settled elsewhere")
		window.panBy(4)
		const replacement = app.doc()
		replacement.nodes[0][1] += 90
		app.replace(replacement, true)
		app.setNote(0, "replacement with the same link count")
		window.checkInk("replaced layout before a content notification")
		window.panBy(4)
		app.view.z *= 0.75
		window.checkInk("zoom")
		window.panBy(4)
	})
	await page.emulateMedia({ colorScheme: "dark" })
	await tick(page, FRAME)
	await expect.poll(() => page.evaluate(() => window.think.renderer.pal.dark)).toBe(true)
	await page.evaluate(() => {
		window.checkInk("palette")
		window.panBy(4)
	})
	await page.setViewportSize({ width: 840, height: 500 })
	await tick(page, FRAME)
	await page.evaluate(() => {
		window.checkInk("resized")
		window.panBy(4)
		window.think.app.setIcon(0, "lucide:house")
	})
	await tick(page, FRAME)
	await tick(page, FRAME)
	await page.evaluate(() => {
		window.think.renderer.remeasure()
		window.checkInk("loaded icon and remeasured labels")
		window.panBy(4)
	})
	const cdp = await page.context().newCDPSession(page)
	await cdp.send("Emulation.setDeviceMetricsOverride", {
		width: 840,
		height: 500,
		deviceScaleFactor: 2,
		mobile: false,
	})
	await tick(page, FRAME)
	await expect.poll(() => page.evaluate(() => window.think.renderer.canvas.width)).toBe(1680)
	await page.evaluate(() => window.checkInk("new DPR at same viewport size"))
})
