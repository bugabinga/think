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
		let x0 = Infinity
		let y0 = Infinity
		let x1 = -Infinity
		let y1 = -Infinity
		let tint = 0
		for (const i of grp.nodes) {
			if (!tint && g.color[i]) tint = g.color[i]
			x0 = Math.min(x0, g.x[i] - g.hw[i])
			x1 = Math.max(x1, g.x[i] + g.hw[i])
			y0 = Math.min(y0, g.y[i] - g.hh[i])
			y1 = Math.max(y1, g.y[i] + g.hh[i])
		}
		if (x1 < L || x0 > R || y1 < T || y0 > B) continue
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
		for (const grp of list)
			for (const i of grp.nodes)
				c0.roundRect(
					g.x[i] - g.hw[i] - p,
					g.y[i] - g.hh[i] - p,
					(g.hw[i] + p) * 2,
					(g.hh[i] + p) * 2,
					g.hh[i] + p,
				)
		c0.fill()
		c0.lineCap = "round"
		c0.lineWidth = 80
		c0.beginPath()
		for (const grp of list)
			for (const e of grp.links) {
				c0.moveTo(g.x[g.a[e]], g.y[g.a[e]])
				c0.lineTo(g.x[g.b[e]], g.y[g.b[e]])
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
