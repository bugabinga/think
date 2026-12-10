import type { App } from "../app"
import type { Group } from "../core/topology"
import type { Palette } from "./theme"

/** Offscreen buffers at 1/4, 1/8 and 1/16 of the screen. */
const buffers = [0, 1, 2].map(() => document.createElement("canvas"))
const contexts = buffers.map((b) => b.getContext("2d") as CanvasRenderingContext2D)

/**
 * Soft clouds behind groups. Each group's union shape is filled opaque at 1/4 resolution, blurred by
 * downsampling to 1/16 and back up with bilinear filtering, then composited once with low alpha:
 * overlapping members never stack into darker spots.
 */
export function drawClouds(
	ctx: CanvasRenderingContext2D,
	app: App,
	pal: Palette,
	groups: Group[],
	W: number,
	H: number,
	dpr: number,
	ox: number,
	oy: number,
) {
	const { g, view } = app
	const sizes = [4, 8, 16].map((f) => [Math.ceil(W / f) + 4, Math.ceil(H / f) + 4])
	buffers.forEach((b, i) => {
		if (b.width !== sizes[i][0] || b.height !== sizes[i][1]) {
			b.width = sizes[i][0]
			b.height = sizes[i][1]
		}
	})
	const [c0, c1, c2] = contexts
	const pass = (dst: CanvasRenderingContext2D, src: HTMLCanvasElement, w: number, h: number) => {
		dst.setTransform(1, 0, 0, 1, 0, 0)
		dst.clearRect(0, 0, dst.canvas.width, dst.canvas.height)
		dst.imageSmoothingEnabled = true
		dst.drawImage(src, 0, 0, w, h)
	}
	const k = view.z / 4
	// world rectangle on screen, grown by the cloud's reach
	const reach = 80
	const L = -ox / view.z - reach
	const T = -oy / view.z - reach
	const R = (W - ox) / view.z + reach
	const B = (H - oy) / view.z + reach
	// one blur pass per tint: groups sharing a colour share a pass (their clouds merge, never stack)
	const byTint = new Map<number, Group[]>()
	for (const grp of groups) {
		const [x0, y0, x1, y1] = g.bounds(grp.nodes)
		if (x1 < L || x0 > R || y1 < T || y0 > B) continue
		const tint = g.color[grp.nodes.find((i) => g.color[i]) ?? grp.nodes[0]]
		const list = byTint.get(tint)
		if (list) list.push(grp)
		else byTint.set(tint, [grp])
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
	ctx.imageSmoothingEnabled = true
	ctx.globalAlpha = app.cfg.cloud * 0.6
	for (const [tint, list] of byTint) {
		c0.setTransform(1, 0, 0, 1, 0, 0)
		c0.clearRect(0, 0, sizes[0][0], sizes[0][1])
		c0.setTransform(k, 0, 0, k, ox / 4, oy / 4)
		c0.fillStyle = c0.strokeStyle = pal.colors[tint] ?? pal.colors[0]
		c0.beginPath()
		const p = 24
		const far = view.z <= 0.3
		for (const grp of list)
			for (const i of grp.nodes) {
				if (g.x[i] + g.hw[i] < L || g.x[i] - g.hw[i] > R || g.y[i] + g.hh[i] < T || g.y[i] - g.hh[i] > B)
					continue // off screen, with its reach: a big group draws only what shows
				const [x, y, w, h] = [
					g.x[i] - g.hw[i] - p,
					g.y[i] - g.hh[i] - p,
					(g.hw[i] + p) * 2,
					(g.hh[i] + p) * 2,
				]
				if (far)
					c0.rect(x, y, w, h) // the blur rounds it anyway
				else c0.roundRect(x, y, w, h, g.hh[i] + p)
			}
		c0.fill()
		c0.lineCap = "round"
		c0.lineWidth = 80
		c0.beginPath()
		for (const grp of list)
			for (const e of grp.links) {
				const ax = g.x[g.a[e]]
				const ay = g.y[g.a[e]]
				const bx = g.x[g.b[e]]
				const by = g.y[g.b[e]]
				if (Math.max(ax, bx) < L || Math.min(ax, bx) > R || Math.max(ay, by) < T || Math.min(ay, by) > B)
					continue
				c0.moveTo(ax, ay)
				c0.lineTo(bx, by)
			}
		c0.stroke()
		pass(c1, buffers[0], sizes[0][0] / 2, sizes[0][1] / 2)
		pass(c2, buffers[1], sizes[1][0] / 2, sizes[1][1] / 2)
		pass(c1, buffers[2], sizes[2][0] * 2, sizes[2][1] * 2)
		pass(c0, buffers[1], sizes[1][0] * 2, sizes[1][1] * 2)
		ctx.drawImage(buffers[0], 0, 0, sizes[0][0] * 4, sizes[0][1] * 4)
	}
	ctx.globalAlpha = 1
}
