import { type App, now } from "../app"
import { F, Link } from "../core/graph"
import { drawIcon } from "../icons"
import { drawClouds } from "./clouds"
import { inkOn, mix, type Palette, rgb } from "./theme"

export const FONT = '500 14px "Space Grotesk Variable", system-ui, sans-serif'
const ICON = 22
const PAD = 16
const MAX_HALF = 150

const outBack = (p: number) => {
	const q = p - 1
	return 1 + 2.70158 * q * q * q + 1.70158 * q * q
}

let measureCtx: CanvasRenderingContext2D | undefined
/** Half width a node needs for its title and icon. Circles (no title) are 26. */
export function measure(title: string, icon: string): number {
	if (!title) return 26
	measureCtx ??= document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D
	measureCtx.font = FONT
	const w = measureCtx.measureText(title).width + PAD * 2 + (icon ? ICON + 6 : 0)
	return Math.min(MAX_HALF, w / 2)
}

/** Draws the app's state onto a canvas: dot grid, group clouds, links, nodes, effects. */
export class Renderer {
	private ctx: CanvasRenderingContext2D
	private sprites = new Map<string, HTMLCanvasElement>()
	private fitted = new Map<string, string>()
	w = 1
	h = 1
	dpr = 1
	/** True while something animates by itself (dependency flow, pulses), so frames keep coming. */
	animating = false

	constructor(
		readonly canvas: HTMLCanvasElement,
		private app: App,
		public pal: Palette,
	) {
		this.ctx = canvas.getContext("2d") as CanvasRenderingContext2D
	}

	setPalette(p: Palette) {
		this.pal = p
		this.sprites.clear()
		this.app.dirty = true
	}

	resize() {
		this.dpr = Math.min(devicePixelRatio || 1, 2)
		this.w = innerWidth
		this.h = innerHeight
		this.canvas.width = Math.round(this.w * this.dpr)
		this.canvas.height = Math.round(this.h * this.dpr)
		this.app.dirty = true
	}

	/** Screen to world coordinates. */
	toWorld(sx: number, sy: number) {
		const v = this.app.view
		return { x: (sx - this.w / 2) / v.z + v.x, y: (sy - this.h / 2) / v.z + v.y }
	}

	/** A node body: flat shape with one gentle light gradient; cached per colour, shape, size bucket, theme. */
	private sprite(color: number, hw: number, hh: number, scale: number) {
		let bucket = 32
		const need = hh * 4 * scale
		while (bucket < need && bucket < 1024) bucket *= 2
		const key = `${color}|${hw}|${hh}|${bucket}`
		let c = this.sprites.get(key)
		if (c) return c
		const k = bucket / (hh * 4) // sprite px per world px; the shape is drawn at 2× its size for margin
		c = document.createElement("canvas")
		c.width = Math.ceil((hw * 2 + hh * 2) * k)
		c.height = bucket
		const g = c.getContext("2d") as CanvasRenderingContext2D
		g.scale(k, k)
		const cx = hw + hh
		const cy = hh * 2
		const base = rgb(this.pal.colors[color] ?? this.pal.colors[0])
		if (!this.pal.dark) {
			// light theme only: a barely-there contact shadow so shapes sit on the ground
			g.shadowColor = "rgba(0,0,0,.10)"
			g.shadowBlur = hh * 0.25 * k
			g.shadowOffsetY = hh * 0.1 * k
		}
		const grad = g.createLinearGradient(cx - hw * 0.7, cy - hh * 0.7, cx + hw * 0.7, cy + hh * 0.7)
		grad.addColorStop(0, mix(base, [255, 255, 255], 0.09))
		grad.addColorStop(0.5, mix(base, [0, 0, 0], 0))
		grad.addColorStop(1, mix(base, [0, 0, 0], 0.14))
		g.fillStyle = grad
		g.beginPath()
		g.roundRect(cx - hw, cy - hh, hw * 2, hh * 2, hh)
		g.fill()
		this.sprites.set(key, c)
		if (this.sprites.size > 512) this.sprites.delete(this.sprites.keys().next().value as string)
		return c
	}

	/** The title, shortened with an ellipsis to fit the node. */
	private fit(title: string, max: number) {
		const key = `${max}|${title}`
		let s = this.fitted.get(key)
		if (s !== undefined) return s
		s = title
		if (this.ctx.measureText(s).width > max) {
			while (s.length > 1 && this.ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1)
			s = `${s.trimEnd()}…`
		}
		if (this.fitted.size > 4096) this.fitted.clear()
		this.fitted.set(key, s)
		return s
	}

	private ring(x: number, y: number, hw: number, hh: number, pad: number, color: string, width: number) {
		const { ctx } = this
		ctx.strokeStyle = color
		ctx.lineWidth = width
		ctx.beginPath()
		ctx.roundRect(x - hw - pad, y - hh - pad, (hw + pad) * 2, (hh + pad) * 2, hh + pad)
		ctx.stroke()
	}

	private node(i: number, t: number, lifted: boolean, px: number, z: number) {
		const { ctx, app, pal } = this
		const g = app.g
		let s = 1
		const born = app.born.get(i)
		if (born !== undefined) {
			const age = (t - born) / 380
			if (age >= 1) app.born.delete(i)
			else s = outBack(Math.max(0, age))
		}
		if (lifted) s *= app.trashHot ? 0.62 : 1.06
		if (s <= 0) return
		const x = g.x[i]
		const y = g.y[i]
		const hw = g.hw[i] * s
		const hh = g.hh[i] * s
		const sp = this.sprite(g.color[i], g.hw[i], g.hh[i], z * this.dpr * s)
		const k = (hh * 4) / sp.height
		ctx.drawImage(sp, x - (g.hw[i] + g.hh[i]) * s, y - hh * 2, sp.width * k, hh * 4)
		// content, unless too small to read
		const title = g.title[i]
		const icon = g.icon[i]
		if ((title || icon) && z * s > 0.3) {
			const fill = pal.colors[g.color[i]] ?? pal.colors[0]
			const ink = inkOn(fill, pal.ink, pal.inkOnLight)
			ctx.save()
			ctx.translate(x, y)
			ctx.scale(s, s)
			ctx.fillStyle = ink
			if (title) {
				ctx.font = FONT
				const iw = icon ? ICON + 6 : 0
				const text = this.fit(title, g.hw[i] * 2 - PAD * 2 - iw)
				const tw = ctx.measureText(text).width
				const left = -(tw + iw) / 2
				if (icon) drawIcon(ctx, icon, left + ICON / 2, 0, ICON, ink)
				ctx.font = FONT
				ctx.fillStyle = ink
				ctx.textAlign = "left"
				ctx.textBaseline = "middle"
				ctx.fillText(text, left + iw, 1)
			} else drawIcon(ctx, icon, 0, 0, ICON + 4, ink)
			ctx.restore()
		}
		if (app.selNodes.has(i)) this.ring(x, y, hw, hh, 6 * px, pal.accent, 2.5 * px)
		if (i === app.candidate) {
			ctx.globalAlpha = 0.55 + 0.45 * Math.sin(t / 90)
			this.ring(x, y, hw, hh, 10 * px, pal.focus, 3 * px)
			ctx.globalAlpha = 1
		}
	}

	private segment(a: number, b: number) {
		const g = this.app.g
		this.ctx.moveTo(g.x[a], g.y[a])
		this.ctx.lineTo(g.x[b], g.y[b])
	}

	/** Strokes links of one type. `color` set means highlighted (selected, hovered, straining). */
	private links(list: number[], type: Link, color: string | null, px: number, t: number) {
		const { ctx, app, pal } = this
		const g = app.g
		const w = color ? 1.6 : 1
		ctx.lineCap = "round"
		ctx.setLineDash([])
		ctx.strokeStyle = ctx.fillStyle = color ?? pal.link
		if (type === Link.Group) {
			ctx.lineWidth = Math.max(2.6, 1.6 * px) * w
			ctx.beginPath()
			for (const e of list) this.segment(g.a[e], g.b[e])
			ctx.stroke()
		} else if (type === Link.Loose) {
			const a = ctx.globalAlpha
			if (!color) ctx.globalAlpha *= 0.7
			ctx.lineWidth = Math.max(2, 1.4 * px) * w
			ctx.setLineDash([0.01, Math.max(6, 5 * px)])
			ctx.beginPath()
			for (const e of list) this.segment(g.a[e], g.b[e])
			ctx.stroke()
			ctx.setLineDash([])
			ctx.globalAlpha = a
		} else if (type === Link.Opposes) {
			ctx.lineWidth = Math.max(1.2, 0.9 * px) * w
			ctx.beginPath()
			const o = Math.max(2.4, 1.8 * px)
			for (const e of list) {
				const a = g.a[e]
				const b = g.b[e]
				const dx = g.x[b] - g.x[a]
				const dy = g.y[b] - g.y[a]
				const d = Math.hypot(dx, dy) || 1
				const qx = (-dy / d) * o
				const qy = (dx / d) * o
				ctx.moveTo(g.x[a] + qx, g.y[a] + qy)
				ctx.lineTo(g.x[b] + qx, g.y[b] + qy)
				ctx.moveTo(g.x[a] - qx, g.y[a] - qy)
				ctx.lineTo(g.x[b] - qx, g.y[b] - qy)
			}
			ctx.stroke()
		} else {
			// depends: line plus arrowhead at the target's rim; links on a cycle in the error colour
			const cyclic = app.sim.topo.cyclic
			ctx.lineWidth = Math.max(1.6, 1.1 * px) * w
			for (const onCycle of color ? [false] : [false, true]) {
				const sel = color ? list : list.filter((e) => !!cyclic[e] === onCycle)
				if (!sel.length) continue
				if (onCycle) ctx.strokeStyle = ctx.fillStyle = pal.error
				ctx.beginPath()
				for (const e of sel) this.segment(g.a[e], g.b[e])
				ctx.stroke()
				ctx.beginPath()
				for (const e of sel) {
					const a = g.a[e]
					const b = g.b[e]
					const dx = g.x[b] - g.x[a]
					const dy = g.y[b] - g.y[a]
					const d = Math.hypot(dx, dy) || 1
					const ux = dx / d
					const uy = dy / d
					const rim = rimDistance(g.hw[b], g.hh[b], ux, uy) + 3
					const tx = g.x[b] - ux * rim
					const ty = g.y[b] - uy * rim
					const h = Math.max(9, 7 * px) * w
					const hw = h * 0.5
					ctx.moveTo(tx, ty)
					ctx.lineTo(tx - ux * h - uy * hw, ty - uy * h + ux * hw)
					ctx.lineTo(tx - ux * h + uy * hw, ty - uy * h - ux * hw)
					ctx.closePath()
				}
				ctx.fill()
			}
			if (color) {
				// flow: dashes travelling from source to target
				ctx.strokeStyle = pal.flow
				ctx.lineWidth = Math.max(1.2, 0.8 * px)
				ctx.setLineDash([4 * px, 10 * px])
				ctx.lineDashOffset = (-t / 30) * px
				ctx.beginPath()
				for (const e of list) this.segment(g.a[e], g.b[e])
				ctx.stroke()
				ctx.setLineDash([])
			}
		}
	}

	draw(t = now()) {
		const { ctx, app, pal, w: W, h: H, dpr } = this
		const g = app.g
		const { z } = app.view
		const ox = W / 2 - app.view.x * z
		const oy = H / 2 - app.view.y * z
		let animating = false
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
		ctx.clearRect(0, 0, W, H)

		// dot grid
		let step = 32
		while (step * z < 20) step *= 2
		const sp = step * z
		const x0 = ((ox % sp) + sp) % sp
		const y0 = ((oy % sp) + sp) % sp
		ctx.fillStyle = pal.dot
		ctx.beginPath()
		for (let x = x0; x < W; x += sp) for (let y = y0; y < H; y += sp) ctx.rect(x - 1, y - 1, 2, 2)
		ctx.fill()

		const topo = app.sim.sync()
		if (topo.groups.length && app.cfg.cloud > 0) drawClouds(ctx, app, pal, topo.groups, W, H, dpr, ox, oy)

		ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * ox, dpr * oy)
		const px = 1 / z
		const margin = 160
		const L = -ox / z - margin
		const T = -oy / z - margin
		const R = (W - ox) / z + margin
		const B = (H - oy) / z + margin

		// links, batched by type; highlighted ones on top
		const byType: number[][] = [[], [], [], []]
		const hot: number[] = []
		for (let e = 0; e < g.linkEnd; e++) {
			if (!g.linkAlive[e]) continue
			const a = g.a[e]
			const b = g.b[e]
			if (
				Math.max(g.x[a], g.x[b]) < L ||
				Math.min(g.x[a], g.x[b]) > R ||
				Math.max(g.y[a], g.y[b]) < T ||
				Math.min(g.y[a], g.y[b]) > B
			)
				continue
			const straining = app.sim.strain[e] > 0.3 && (g.flags[a] & F.Pinned) !== (g.flags[b] & F.Pinned)
			if (app.selLinks.has(e) || e === app.hoverLink || straining) hot.push(e)
			else byType[g.type[e]].push(e)
		}
		for (let ty = 0; ty < 4; ty++) if (byType[ty].length) this.links(byType[ty], ty as Link, null, px, t)
		for (const e of hot) {
			let color = pal.accent
			if (!app.selLinks.has(e) && e !== app.hoverLink) {
				color = pal.error
				ctx.globalAlpha = 0.4 + 0.6 * Math.min(1, (app.sim.strain[e] - 0.3) / 0.7)
			} else if (!app.selLinks.has(e)) color = pal.focus
			this.links([e], g.type[e] as Link, color, px, t)
			ctx.globalAlpha = 1
			if (g.type[e] === Link.Depends && (app.selLinks.has(e) || e === app.hoverLink)) animating = true
		}

		// ghost preview of the links a drop would make
		if (app.candidate >= 0) {
			animating = true
			ctx.setLineDash([8 * px, 7 * px])
			ctx.lineDashOffset = (-t / 25) * px
			ctx.strokeStyle = pal.focus
			ctx.lineWidth = Math.max(2.2, 1.6 * px)
			ctx.beginPath()
			for (const s of app.ghost) this.segment(s, app.candidate)
			ctx.stroke()
			ctx.setLineDash([])
		}

		// nodes: resting first, dragged ones on top
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!g.alive(i) || g.flags[i] & F.Pinned) continue
			const r = g.hw[i]
			if (g.x[i] + r < L || g.x[i] - r > R || g.y[i] < T || g.y[i] > B) continue
			this.node(i, t, false, px, z)
		}
		for (const i of app.selNodes) if (g.flags[i] & F.Pinned) this.node(i, t, true, px, z)
		if (app.born.size) animating = true

		// effects
		for (let k = app.fx.length - 1; k >= 0; k--) {
			const f = app.fx[k]
			const p = (t - f.t0) / f.d
			if (p >= 1) {
				app.fx.splice(k, 1)
				continue
			}
			animating = true
			if (p < 0) continue
			ctx.globalAlpha = 1 - p
			if (f.k === "tear") {
				const mx = (f.ax + f.bx) / 2
				const my = (f.ay + f.by) / 2
				const q = 1 - (1 - p) ** 3
				ctx.strokeStyle = pal.error
				ctx.lineWidth = Math.max(2, 1.2 * px)
				ctx.beginPath()
				ctx.moveTo(f.ax, f.ay)
				ctx.lineTo(mx + (f.ax - mx) * q, my + (f.ay - my) * q)
				ctx.moveTo(f.bx, f.by)
				ctx.lineTo(mx + (f.bx - mx) * q, my + (f.by - my) * q)
				ctx.stroke()
				const r = (4 + 22 * q) * px
				this.ring(mx, my, 0, 0, r, pal.error, 2 * px)
			} else if (f.k === "poof") {
				const r = 30 + 50 * p
				this.ring(f.x, f.y, 0, 0, r, pal.colors[f.c] ?? pal.colors[0], (3 * (1 - p) + 1) * px)
			} else if (f.k === "ring" && g.alive(f.i)) {
				this.ring(g.x[f.i], g.y[f.i], g.hw[f.i], g.hh[f.i], 6 + 14 * p, pal.accent, 3 * px)
			} else if (f.k === "link" && g.alive(f.a) && g.alive(f.b)) {
				ctx.strokeStyle = pal.focus
				ctx.lineWidth = Math.max(5, 3 * px)
				ctx.beginPath()
				this.segment(f.a, f.b)
				ctx.stroke()
			}
			ctx.globalAlpha = 1
		}

		// blade trail, in screen space
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
		const trail = app.trail
		while (trail.length && t - trail[0].t > 220) trail.shift()
		if (trail.length) animating = true
		ctx.lineCap = "round"
		const [r, gg, b] = rgb(pal.accent)
		for (let k = 1; k < trail.length; k++) {
			const a = 1 - (t - trail[k].t) / 220
			ctx.strokeStyle = `rgba(${r},${gg},${b},${0.75 * a})`
			ctx.lineWidth = 1 + 4 * a
			ctx.beginPath()
			ctx.moveTo(trail[k - 1].x, trail[k - 1].y)
			ctx.lineTo(trail[k].x, trail[k].y)
			ctx.stroke()
		}
		this.animating = animating
	}
}

/** Distance from a stadium shape's centre to its rim along unit direction (ux, uy). */
export function rimDistance(hw: number, hh: number, ux: number, uy: number) {
	const flat = hw - hh // half length of the straight part
	if (flat <= 0) return hh
	// ray from centre hits the top/bottom edge within the flat part, else one of the end caps
	const ax = Math.abs(ux)
	const ay = Math.abs(uy)
	if (ay > 1e-9) {
		const t = hh / ay
		if (t * ax <= flat) return t
	}
	// cap centred at (flat, 0): solve |t·u − (flat, 0)| = hh
	const b = ax * flat
	return b + Math.sqrt(b * b - flat * flat + hh * hh)
}
