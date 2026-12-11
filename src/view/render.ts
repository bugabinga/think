import { type App, now } from "../app"
import { F, Link, NODE_SIZE } from "../core/graph"
import { drawIcon } from "../icons"
import { BORN } from "../timing"
import { drawClouds } from "./clouds"
import { type Box, clip, LabelLayout, type Placement, type Position } from "./label-layout"
import { inkOn, mix, type Palette, rgb } from "./theme"

export const FONT = '500 14px "Space Grotesk Variable", system-ui, sans-serif'
const reduceMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
const graphemes = new Intl.Segmenter()
const MIN_CACHED_LINKS = 1024
const VIEW_MARGIN = 160
const DIM = 0.22
const LINK_LABEL_MIN_ZOOM = 0.8 // 14px type drops out below 11.2 CSS px
const LINK_LABEL_ATTEMPTS = 384

type Label = { title: string; max: number; text: string }

const outBack = (p: number) => {
	const q = p - 1
	return 1 + 2.70158 * q * q * q + 1.70158 * q * q
}

/** Draws the app's state onto a canvas: dot grid, group clouds, links, nodes, effects. */
export class Renderer {
	/** Only unhighlighted relation ink: labels, clouds and interaction feedback stay live. */
	private ink?: {
		ctx: CanvasRenderingContext2D
		valid: boolean // invalid pixels can still supply the surface for the next rebuild
		tiled: boolean // clipped paths must keep the same raster clip, even on a fresh frame
		x: number
		y: number
		scale: number
		topology: number
		layout: number
		hover: number
		selected: number[] // excluding the cached hover, which is already drawn live
		hot: number[]
	}
	private inkBounds?: { topology: number; layout: number; rect: [number, number, number, number] }
	private ctx: CanvasRenderingContext2D
	/** Per colour, from the palette: body gradient (local to a node's centre) and the ink on it. */
	private bodies: CanvasGradient[] = []
	private inks: string[] = []
	private labels: Label[] = []
	private linkPositions = new Map<number, Position>()
	/** The world transform of the current frame, restored after each node. */
	private world: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0]
	w = 1
	h = 1
	dpr = 1
	/** Some node is off screen, or all of them are a speck far out: worth offering to show everything. */
	lost = false
	/** True while something animates by itself (dependency flow, pulses), so frames keep coming. */
	animating = false

	constructor(
		readonly canvas: HTMLCanvasElement,
		private app: App,
		public pal: Palette,
	) {
		this.ctx = canvas.getContext("2d") as CanvasRenderingContext2D
		this.setPalette(pal)
		app.listen((change) => {
			if (change === "geometry") this.inkBounds = undefined
			const ink = this.ink
			if (!ink?.valid || change === "overlay") return
			if (
				change === "selection" &&
				ink.selected.length === app.selLinks.size - Number(app.selLinks.has(ink.hover)) &&
				ink.selected.every((e) => app.selLinks.has(e))
			)
				return
			ink.valid = false
		})
	}

	/** Forgets measured titles, e.g. once a font has loaded. */
	remeasure() {
		this.labels = []
		this.farCache.clear()
		this.app.dirty = true
	}

	setPalette(p: Palette) {
		this.ink = undefined
		this.pal = p
		const hh = NODE_SIZE / 2
		this.bodies = p.colors.map((c) => {
			const base = rgb(c)
			const grad = this.ctx.createLinearGradient(-hh * 0.6, -hh, hh * 0.6, hh)
			grad.addColorStop(0, mix(base, [255, 255, 255], 0.09))
			grad.addColorStop(0.5, c)
			grad.addColorStop(1, mix(base, [0, 0, 0], 0.14))
			return grad
		})
		this.inks = p.colors.map((c) => inkOn(c, p.ink, p.inkOnLight))
		this.app.dirty = true
	}

	resize() {
		this.ink = undefined
		this.world[0] = 0 // first draw at this size isn't a pan
		this.dpr = Math.min(devicePixelRatio || 1, 2)
		this.w = innerWidth
		this.h = innerHeight
		this.canvas.width = Math.round(this.w * this.dpr)
		this.canvas.height = Math.round(this.h * this.dpr)
		this.app.dirty = true
	}

	/**
	 * Too far out for labels on nodes: a few are named, readable, below them on the canvas. The selected
	 * first, then the one under the mouse, then the hubs (most links) wherever there is room.
	 */
	private farLabels(L: number, R: number, T: number, B: number, lit?: ReadonlySet<number>) {
		const { ctx, app } = this
		const { g, view } = app
		const z = view.z
		const visible = (i: number) => g.x[i] > L && g.x[i] < R && g.y[i] > T && g.y[i] < B
		const hubs: number[] = []
		if (lit) {
			for (const i of lit) if (g.title[i] && !g.icon[i] && visible(i)) hubs.push(i)
		} else {
			for (let i = 0; i < g.nodeEnd; i++)
				if (g.alive(i) && g.degree[i] > 2 && g.title[i] && !g.icon[i] && visible(i)) hubs.push(i)
		}
		hubs.sort((a, b) => g.degree[b] - g.degree[a])
		const sel = app.selNodes.size <= 64 ? [...app.selNodes] : []
		const hover = app.selNodes.has(app.hoverNode) ? -1 : app.hoverNode // drawn once, not twice
		// the hovered node is named last: always, but never at the cost of a hub's name
		const order = [...sel, ...hubs.filter((i) => i !== hover && !app.selNodes.has(i)).slice(0, 400), hover]
		const taken: Box[] = []
		ctx.font = FONT
		ctx.textAlign = "center"
		ctx.textBaseline = "top"
		ctx.fillStyle = this.pal.dark ? this.pal.ink : this.pal.inkOnLight
		let placed = 0
		for (const [k, i] of order.entries()) {
			if (i < 0 || !g.alive(i) || !g.title[i] || g.icon[i] || !visible(i)) continue
			const chosen = k < sel.length || i === hover // selected or hovered: always shown
			if (!chosen && placed >= 40) continue
			const { text, w } = this.farLabel(g.title[i])
			const sx = (g.x[i] - view.x) * z + this.w / 2
			const sy = (g.y[i] + g.radius(i) - view.y) * z + this.h / 2 + 8
			const box = { l: sx - w / 2 - 4, t: sy - 2, r: sx + w / 2 + 4, b: sy + 20 }
			if (!chosen && taken.some((o) => box.l <= o.r && box.r >= o.l && box.t <= o.b && box.b >= o.t)) continue
			taken.push(box)
			if (!chosen) placed++
			ctx.globalAlpha = chosen ? 1 : 0.7 // a hub's name is a landmark, quieter than a chosen one's
			ctx.save()
			ctx.translate(g.x[i], g.y[i] + g.radius(i) + 8 / z)
			ctx.scale(1 / z, 1 / z)
			ctx.fillText(text, 0, 0)
			ctx.restore()
		}
		ctx.globalAlpha = 1
		return taken
	}

	private farCache = new Map<string, { text: string; w: number }>()
	/** A title as a far label: cut to 40 graphemes, and its width. Cached: labels are drawn every frame. */
	private farLabel(title: string) {
		let l = this.farCache.get(title)
		if (!l) {
			if (this.farCache.size > 4000) this.farCache.clear()
			const parts = Array.from(graphemes.segment(title), (p) => p.segment)
			const text = parts.length > 40 ? `${parts.slice(0, 39).join("")}…` : title
			l = { text, w: this.ctx.measureText(text).width }
			this.farCache.set(title, l)
		}
		return l
	}

	/** Screen to world coordinates. */
	toWorld(sx: number, sy: number) {
		const v = this.app.view
		return { x: (sx - this.w / 2) / v.z + v.x, y: (sy - this.h / 2) / v.z + v.y }
	}

	/** The title shortened with an ellipsis to fit `max`; cached per node until title or width change. */
	private label(i: number, max: number) {
		const title = this.app.g.title[i]
		let l = this.labels[i]
		if (l && l.title === title && l.max === max) return l
		const { ctx } = this
		ctx.font = FONT
		let text = title
		if (ctx.measureText(text).width > max) {
			// longest prefix of whole graphemes that fits with the ellipsis: binary search
			const parts = Array.from(graphemes.segment(title), (p) => p.segment)
			let lo = 1
			let hi = parts.length - 1
			while (lo < hi) {
				const mid = (lo + hi + 1) >> 1
				if (ctx.measureText(`${parts.slice(0, mid).join("").trimEnd()}…`).width <= max) lo = mid
				else hi = mid - 1
			}
			text = `${parts.slice(0, lo).join("").trimEnd()}…`
		}
		l = { title, max, text }
		this.labels[i] = l
		return l
	}

	private ring(x: number, y: number, r: number, color: string, width: number) {
		const { ctx } = this
		ctx.strokeStyle = color
		ctx.lineWidth = width
		ctx.beginPath()
		ctx.arc(x, y, r, 0, Math.PI * 2)
		ctx.stroke()
	}

	private nodeScale(i: number, t: number, lifted: boolean) {
		const born = this.app.born.get(i)
		const s = born === undefined ? 1 : outBack(Math.max(0, Math.min(1, (t - born) / BORN)))
		return lifted ? s * (this.app.trashHot ? 0.62 : 1.06) : s
	}

	private node(i: number, t: number, lifted: boolean, px: number, z: number, dim = false) {
		const { ctx, app, pal } = this
		const g = app.g
		const s = this.nodeScale(i, t, lifted)
		if (s <= 0) return
		const x = g.x[i]
		const y = g.y[i]
		const r = g.radius(i)
		const c = g.color[i] < this.bodies.length ? g.color[i] : 0
		const [a, , , d, e, f] = this.world
		ctx.setTransform(a * s, 0, 0, d * s, e + a * x, f + d * y) // node-local, scaled by the pop-in
		if (!pal.dark) {
			// light theme only: a barely-there contact shadow so shapes sit on the ground
			ctx.fillStyle = "rgba(0,0,0,.07)"
			ctx.beginPath()
			ctx.arc(0, 2.5, r, 0, Math.PI * 2)
			ctx.fill()
		}
		ctx.fillStyle = this.bodies[c]
		ctx.beginPath()
		ctx.arc(0, 0, r, 0, Math.PI * 2)
		ctx.fill()
		// content, unless too small to read
		const title = g.title[i]
		const icon = g.icon[i]
		if (!dim && z * s > 0.3) {
			if (icon) drawIcon(ctx, icon, 0, 0, 26, this.inks[c])
			else if (title) {
				ctx.font = FONT
				ctx.fillStyle = this.inks[c]
				ctx.textAlign = "center"
				ctx.textBaseline = "middle"
				ctx.fillText(this.label(i, 2 * r - 20).text, 0, 1)
			}
		}
		ctx.setTransform(...this.world)
		if (app.selNodes.has(i)) this.ring(x, y, r * s + 6 * px, pal.accent, 2.5 * px)
		if (i === app.candidate) {
			ctx.globalAlpha = 0.55 + 0.45 * Math.sin(t / 90)
			this.ring(x, y, r * s + 10 * px, pal.focus, 3 * px)
			ctx.globalAlpha = 1
		}
	}

	private segment(a: number, b: number, ctx = this.ctx) {
		const g = this.app.g
		ctx.moveTo(g.x[a], g.y[a])
		ctx.lineTo(g.x[b], g.y[b])
	}

	/** Strokes links of one type. `color` set means highlighted (selected, hovered, straining). */
	private links(list: number[], type: Link, color: string | null, px: number, t: number, ctx = this.ctx) {
		const { app, pal } = this
		const g = app.g
		const w = color ? 1.6 : 1
		ctx.lineCap = "round"
		ctx.setLineDash([])
		ctx.strokeStyle = ctx.fillStyle = color ?? pal.link
		if (type === Link.Group) {
			ctx.lineWidth = Math.max(2.6, 1.6 * px) * w
			ctx.beginPath()
			for (const e of list) this.segment(g.a[e], g.b[e], ctx)
			ctx.stroke()
		} else if (type === Link.Loose) {
			const a = ctx.globalAlpha
			if (!color) ctx.globalAlpha *= 0.85
			ctx.lineWidth = Math.max(2.6, 1.6 * px) * w
			ctx.lineDashOffset = 0 // dependency flow in a previous frame must not shift these dots
			ctx.setLineDash([0.01, Math.max(6, 5 * px)])
			ctx.beginPath()
			for (const e of list) this.segment(g.a[e], g.b[e], ctx)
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
				for (const e of sel) this.segment(g.a[e], g.b[e], ctx)
				ctx.stroke()
				ctx.beginPath()
				// Rasterizing one compound path of thousands of arrowheads stalls fitted views.
				// Keep every triangle, its winding, and the ordering of cycle/highlight layers.
				let arrows = 0
				for (const e of sel) {
					const a = g.a[e]
					const b = g.b[e]
					const dx = g.x[b] - g.x[a]
					const dy = g.y[b] - g.y[a]
					const d = Math.hypot(dx, dy) || 1
					const ux = dx / d
					const uy = dy / d
					const rim = g.radius(b) + 3
					const tx = g.x[b] - ux * rim
					const ty = g.y[b] - uy * rim
					const h = Math.max(9, 7 * px) * w
					const hw = h * 0.5
					ctx.moveTo(tx, ty)
					ctx.lineTo(tx - ux * h - uy * hw, ty - uy * h + ux * hw)
					ctx.lineTo(tx - ux * h + uy * hw, ty - uy * h - ux * hw)
					ctx.closePath()
					if (++arrows === 128) {
						ctx.fill()
						ctx.beginPath()
						arrows = 0
					}
				}
				if (arrows) ctx.fill()
			}
			if (color) {
				// flow: dashes travelling from source to target
				ctx.strokeStyle = pal.flow
				ctx.lineWidth = Math.max(1.2, 0.8 * px)
				ctx.setLineDash([4 * px, 10 * px])
				ctx.lineDashOffset = (-t / 30) * px
				ctx.beginPath()
				for (const e of list) this.segment(g.a[e], g.b[e], ctx)
				ctx.stroke()
				ctx.setLineDash([])
			}
		}
	}

	private linkSurface(w: number, h: number) {
		if (this.ink) return this.ink.ctx
		const surface = document.createElement("canvas")
		surface.width = w
		surface.height = h
		surface.addEventListener("contextlost", () => {
			if (this.ink?.ctx.canvas !== surface) return
			this.ink = undefined
			this.app.dirty = true
		})
		return surface.getContext("2d")
	}

	/** Paint ordinary relations; return highlighted relations for live painting above them. */
	private baseLinks(
		pan: boolean,
		flow: number,
		L: number,
		R: number,
		T: number,
		B: number,
		lit?: ReadonlySet<number>,
	) {
		const { app, canvas, ctx, dpr } = this
		const g = app.g
		const pad = Math.ceil(96 * dpr) // backing pixels on each side for short pans
		const w = canvas.width + 2 * pad,
			h = canvas.height + 2 * pad
		// Reuse ordinary ink for a small focus; a large focus paints each relation just once.
		const cacheable =
			!app.awake && !app.dragging && g.linkCount >= MIN_CACHED_LINKS && w * h <= 6 * 1024 * 1024
		const reuse = !lit || lit.size < MIN_CACHED_LINKS
		const [scale, , , , x, y] = this.world
		const inside = (e: number, l: number, r: number, t: number, b: number) => {
			const a = g.a[e],
				end = g.b[e]
			return (
				Math.max(g.x[a], g.x[end]) >= l &&
				Math.min(g.x[a], g.x[end]) <= r &&
				Math.max(g.y[a], g.y[end]) >= t &&
				Math.min(g.y[a], g.y[end]) <= b
			)
		}
		const visible = (e: number) => inside(e, L, R, T, B)
		const paint = (byType: number[][], target = ctx) => {
			for (let ty = 0; ty < 4; ty++)
				if (byType[ty].length) this.links(byType[ty], ty as Link, null, 1 / app.view.z, flow, target)
		}
		const blit = (surface: HTMLCanvasElement, dx: number, dy: number, hot: number[]) => {
			ctx.setTransform(1, 0, 0, 1, 0, 0)
			if (lit) ctx.globalAlpha = DIM
			ctx.drawImage(surface, Math.round(dx) - pad, Math.round(dy) - pad)
			ctx.setTransform(...this.world)
			if (lit) {
				ctx.globalAlpha = 1
				const byType: number[][] = [[], [], [], []]
				for (const e of lit) if (visible(e) && !isHot(e)) byType[g.type[e]].push(e)
				paint(byType)
			}
			return hot.filter(visible)
		}
		const isHot = (e: number) =>
			app.selLinks.has(e) ||
			e === app.hoverLink ||
			(app.sim.strain[e] > 0.3 && (g.flags[g.a[e]] & F.Pinned) !== (g.flags[g.b[e]] & F.Pinned))
		if (!cacheable) this.ink = undefined
		const ink = this.ink
		const layout = app.sim.layoutVersion
		let fits = false
		if (cacheable && reuse) {
			let bounds = this.inkBounds
			if (bounds?.topology !== g.topology || bounds.layout !== layout) {
				bounds = { topology: g.topology, layout, rect: g.bounds() }
				this.inkBounds = bounds
			}
			const [l, t, r, b] = bounds.rect
			// Reserve room for offsets, stroke widths, and dependency heads outside the node bounds.
			const bleed = Math.ceil(2 + scale * (3 + 1.2 * Math.max(9, 7 / app.view.z)))
			fits =
				l * scale + x >= bleed &&
				t * scale + y >= bleed &&
				r * scale + x <= canvas.width - bleed &&
				b * scale + y <= canvas.height - bleed
		}
		// Chromium clips paths before rasterizing. Changing the clip changes AA along long
		// crossing strokes. In clipped views, a fresh draw must use the same padded clip as the
		// cached one. Bin the origin, preserving its subpixel phase; each bin fits within the pad.
		const tiled = cacheable && reuse && !fits
		const anchor = (p: number) => {
			const pixel = Math.round(p)
			const stride = 2 * pad
			return Math.round(pixel / stride) * stride + (p - pixel)
		}
		const ix = tiled ? anchor(x) : x
		const iy = tiled ? anchor(y) : y
		const dx = ink ? x - ink.x : 0,
			dy = ink ? y - ink.y : 0
		if (
			cacheable &&
			reuse &&
			ink?.valid &&
			ink.tiled === tiled &&
			ink.scale === scale &&
			ink.layout === layout &&
			ink.topology === g.topology &&
			ink.hover === app.hoverLink &&
			// Never resample a fractional device-pixel translation or reuse a different clip tile.
			Math.abs(dx - Math.round(dx)) < 1e-6 &&
			Math.abs(dy - Math.round(dy)) < 1e-6 &&
			(!tiled || (Math.abs(ix - ink.x) < 1e-6 && Math.abs(iy - ink.y) < 1e-6))
		)
			return blit(ink.ctx.canvas, dx, dy, ink.hot)

		const build = tiled || (fits && pan)
		// Use the raster's own bounds so panning within a tile can't change its edge list.
		const l = build ? (-ix - pad) / scale - VIEW_MARGIN : L
		const r = build ? (canvas.width - ix + pad) / scale + VIEW_MARGIN : R
		const t = build ? (-iy - pad) / scale - VIEW_MARGIN : T
		const b = build ? (canvas.height - iy + pad) / scale + VIEW_MARGIN : B
		const byType: number[][] = [[], [], [], []]
		const focus: number[][] | undefined = lit ? [[], [], [], []] : undefined
		const hot: number[] = []
		for (let e = 0; e < g.linkEnd; e++) {
			if (!g.linkAlive[e] || !inside(e, l, r, t, b)) continue
			if (isHot(e)) hot.push(e)
			else if (!build && focus && lit?.has(e)) focus[g.type[e]].push(e)
			else byType[g.type[e]].push(e)
		}
		const layer =
			build && byType.reduce((n, edges) => n + edges.length, 0) >= MIN_CACHED_LINKS
				? this.linkSurface(w, h)
				: null
		if (layer) {
			layer.setTransform(1, 0, 0, 1, 0, 0)
			layer.clearRect(0, 0, w, h)
			layer.setTransform(scale, 0, 0, scale, ix + pad, iy + pad)
			this.ink = {
				ctx: layer,
				valid: true,
				tiled,
				x: ix,
				y: iy,
				scale,
				topology: g.topology,
				layout,
				hover: app.hoverLink,
				selected: [...app.selLinks].filter((e) => e !== app.hoverLink),
				hot,
			}
			// Store ordinary ink regardless of current focus, so toggling depth can reuse it.
			paint(byType, layer)
			return blit(layer.canvas, x - ix, y - iy, hot)
		}
		if (reuse) this.ink = undefined
		if (lit && focus) {
			// No layer after collecting a cache candidate: split the visible paths in place.
			if (build)
				for (const [ty, edges] of byType.entries()) {
					let len = 0
					for (const e of edges) {
						if (lit.has(e)) {
							if (visible(e)) focus[ty].push(e)
						} else edges[len++] = e
					}
					edges.length = len
				}
			ctx.globalAlpha = DIM
			paint(byType)
			ctx.globalAlpha = 1
			paint(focus)
		} else paint(byType)
		return build ? hot.filter(visible) : hot
	}

	private drawLinkLabels(
		t: number,
		ox: number,
		oy: number,
		hot: number[],
		lit?: ReadonlySet<number>,
		farNames?: Box[],
	) {
		const { ctx, app, pal, w: W, h: H, dpr } = this
		const {
			g,
			view: { z },
			selLinks,
			hoverLink,
		} = app
		const ordinary = z >= LINK_LABEL_MIN_ZOOM
		if (!g.linkLabels.size || (!ordinary && !selLinks.size)) {
			this.linkPositions.clear()
			return
		}

		const sx = (i: number) => ox + g.x[i] * z
		const sy = (i: number) => oy + g.y[i] * z
		const radius = (i: number) => {
			const lifted = !!(g.flags[i] & F.Pinned)
			if (lifted && !app.selNodes.has(i)) return 0
			const s = this.nodeScale(i, t, lifted)
			if (s <= 0) return 0
			const rim = i === app.candidate ? 12 : app.selNodes.has(i) ? 8 : 0
			return (g.radius(i) + (pal.dark ? 0 : 2.5)) * z * s + rim
		}
		const strokePad = (e: number, weight: number) => {
			switch (g.type[e]) {
				case Link.Opposes:
					return Math.max(2.4 * z, 1.8) + (Math.max(1.2 * z, 0.9) * weight) / 2
				case Link.Depends:
					return (Math.max(1.6 * z, 1.1) * weight) / 2
				default:
					return (Math.max(2.6 * z, 1.6) * weight) / 2
			}
		}
		const indexInk = (layout: LabelLayout) => {
			const highlighted = new Set(hot)
			const ink = (e: number) => {
				const a = g.a[e],
					b = g.b[e]
				const ax = sx(a),
					ay = sy(a),
					bx = sx(b),
					by = sy(b)
				const weight = highlighted.has(e) ? 1.6 : 1
				const pad = strokePad(e, weight) + 1
				if (
					Math.max(ax, bx) + pad < 0 ||
					Math.min(ax, bx) - pad > W ||
					Math.max(ay, by) + pad < 0 ||
					Math.min(ay, by) - pad > H
				)
					return
				layout.ink(ax, ay, bx, by, pad)
				if (g.type[e] === Link.Depends) {
					const dx = bx - ax,
						dy = by - ay
					const d = Math.hypot(dx, dy) || 1
					const rim = (g.radius(b) + 3) * z
					const h = Math.max(9 * z, 7) * weight
					layout.ink(
						bx - (dx / d) * rim,
						by - (dy / d) * rim,
						bx - (dx / d) * (rim + h),
						by - (dy / d) * (rim + h),
						h / 2 + 1,
					)
				}
			}
			// Spotlight's faint context lines don't compete with focused text; its nodes still do.
			if (lit) {
				for (const e of lit) ink(e)
				if (g.linkAlive[hoverLink] && !lit.has(hoverLink)) ink(hoverLink)
			} else for (let e = 0; e < g.linkEnd; e++) if (g.linkAlive[e]) ink(e)
			const target = app.candidate
			if (target >= 0)
				for (const s of app.ghost)
					layout.ink(sx(s), sy(s), sx(target), sy(target), Math.max(2.2 * z, 1.6) / 2 + 1)
		}
		const index = () => {
			const layout = new LabelLayout(W, H, indexInk)
			for (let i = 0; i < g.nodeEnd; i++) {
				if (!g.alive(i)) continue
				const r = radius(i) + 2
				if (r <= 2) continue
				const x = sx(i),
					y = sy(i)
				if (x + r >= 0 && x - r <= W && y + r >= 0 && y - r <= H) layout.node(x, y, r)
			}
			if (farNames) for (const box of farNames) layout.far(box)
			return layout
		}

		let layout: LabelLayout | undefined
		const old = this.linkPositions
		const next = new Map<number, Position>()
		const placed: { p: Placement; selected: boolean; text: string; scale: number }[] = []
		let attempts = LINK_LABEL_ATTEMPTS
		let measuring = false
		const tryLabel = (e: number, selected: boolean) => {
			if (!g.linkAlive[e] || (!selected && (!ordinary || (lit && !lit.has(e) && e !== hoverLink)))) return
			const label = g.linkLabels.get(e)
			if (!label) return
			const a = g.a[e],
				b = g.b[e]
			const ax = sx(a),
				ay = sy(a),
				bx = sx(b),
				by = sy(b)
			const bleed = selected ? strokePad(e, 1.6) + 1 : 0
			const visible = clip(ax, ay, bx, by, -bleed, -bleed, W + bleed, H + bleed)
			if (!visible) return
			const ar = radius(a),
				br = radius(b)
			if (!selected && (visible[0] === visible[1] || (bx - ax) ** 2 + (by - ay) ** 2 <= (ar + br) ** 2))
				return
			attempts--
			const scale = selected ? 1 : Math.min(z, 18 / 14)
			if (!measuring) {
				ctx.font = FONT
				measuring = true
			}
			let { text, w } = this.farLabel(label)
			const inset = selected ? 9 : 4
			const max = (W - 12 - 2 * inset) / scale
			if (w > max) {
				if (!selected || max < 1) return
				// Only needed on narrow viewports or for unusually wide glyphs. The base name has ≤ 40 graphemes.
				const parts = Array.from(graphemes.segment(text), (p) => p.segment)
				do {
					parts.pop()
					text = `${parts.join("")}…`
					w = ctx.measureText(text).width
				} while (parts.length && w > max)
				if (w > max) return
			}
			const half = (w * scale) / 2 + inset
			const height = selected ? 13 : 10 * scale
			if (2 * height + 12 > H) return
			layout ??= index()
			const pad = bleed || strokePad(e, e === hoverLink ? 1.6 : 1) + 1
			const p = layout.place({ ax, ay, bx, by, ar, br, pad }, visible, half, height, selected, old.get(e))
			if (!p) return
			layout.reserve(p, selected)
			next.set(e, { at: p.at, side: p.side, lift: p.lift, shift: p.shift })
			placed.push({ p, selected, text, scale })
		}

		// Selection order breaks ties. Existing labels keep their space ahead of new arrivals.
		for (const e of selLinks) {
			if (!attempts) break
			tryLabel(e, true)
		}
		if (ordinary && attempts) {
			if (!selLinks.has(hoverLink)) tryLabel(hoverLink, false)
			for (const e of old.keys()) {
				if (!attempts) break
				if (e !== hoverLink && !selLinks.has(e)) tryLabel(e, false)
			}
			const edges = lit && lit.size < g.linkLabels.size ? lit : g.linkLabels.keys()
			for (const e of edges) {
				if (!attempts) break
				if (e !== hoverLink && !selLinks.has(e) && !old.has(e)) tryLabel(e, false)
			}
		}
		this.linkPositions = next
		if (!placed.length) return

		// Paint in reverse priority above nodes and far names; the primary selected callout is last.
		const fg = pal.dark ? pal.ink : pal.inkOnLight
		const bg = pal.dark ? pal.inkOnLight : pal.ink
		ctx.textAlign = "center"
		ctx.textBaseline = "middle"
		const join = ctx.lineJoin
		ctx.lineJoin = "round"
		for (let i = placed.length - 1; i >= 0; i--) {
			const {
				p: { x, y, ax, ay, box },
				selected,
				text,
				scale,
			} = placed[i]
			if (selected) {
				ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
				ctx.beginPath()
				ctx.moveTo(ax, ay)
				ctx.lineTo(x, y)
				ctx.strokeStyle = bg
				ctx.lineWidth = 5
				ctx.stroke()
				ctx.strokeStyle = pal.accent
				ctx.lineWidth = 2
				ctx.stroke()
				ctx.beginPath()
				ctx.roundRect(box.l + 1, box.t + 1, box.r - box.l - 2, box.b - box.t - 2, 8)
				ctx.fillStyle = bg
				ctx.fill()
				ctx.stroke()
			}
			ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * x, dpr * y)
			if (!selected) {
				ctx.lineWidth = 3
				ctx.strokeStyle = bg
				ctx.strokeText(text, 0, 0)
			}
			ctx.fillStyle = fg
			ctx.fillText(text, 0, 0)
		}
		ctx.lineJoin = join
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
	}

	draw(t = now()) {
		const { ctx, app, pal, w: W, h: H, dpr } = this
		const g = app.g
		const { z } = app.view
		const ox = W / 2 - app.view.x * z
		const oy = H / 2 - app.view.y * z
		let animating = false
		for (const [i, b] of app.born) if (t - b >= BORN || !g.alive(i)) app.born.delete(i)
		// reduced motion: no pop-ins, rings or bursts, and dashes stand still (a gesture's own trail stays)
		const calm = reduceMotion?.matches
		if (calm) {
			app.born.clear()
			app.fx.length = 0
		}
		const flow = calm ? 0 : t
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

		const lit = app.selLinks.size ? undefined : app.spotlight.membership(app.selNodes)
		const topo = app.sim.sync()
		if (topo.groups.length && app.cfg.cloud > 0) {
			// A cloud can span both sides of the focus boundary. Keep it as a quiet backdrop.
			drawClouds(ctx, app, pal, topo.groups, W, H, dpr, ox, oy, lit ? DIM : 1)
		}

		const pan = this.world[0] === dpr * z && (this.world[4] !== dpr * ox || this.world[5] !== dpr * oy)
		this.world = [dpr * z, 0, 0, dpr * z, dpr * ox, dpr * oy]
		ctx.setTransform(...this.world)
		const px = 1 / z
		const margin = VIEW_MARGIN
		const L = -ox / z - margin
		const T = -oy / z - margin
		const R = (W - ox) / z + margin
		const B = (H - oy) / z + margin

		const litLinks = lit && lit.links.size < g.linkCount ? lit.links : undefined
		const hot = this.baseLinks(pan, flow, L, R, T, B, litLinks)
		for (const e of hot) {
			let color = pal.accent
			if (!app.selLinks.has(e) && e !== app.hoverLink) {
				color = pal.error
				const alpha = 0.4 + 0.6 * Math.min(1, (app.sim.strain[e] - 0.3) / 0.7)
				ctx.globalAlpha = litLinks && !litLinks.has(e) && !app.dragging ? alpha * DIM : alpha
			} else if (!app.selLinks.has(e)) color = app.sim.topo.cyclic[e] ? pal.error : pal.focus // a hovered cycle stays red
			this.links([e], g.type[e] as Link, color, px, flow)
			ctx.globalAlpha = 1
			if (g.type[e] === Link.Depends && (app.selLinks.has(e) || e === app.hoverLink)) animating = true
		}

		// Cache blits don't set the round cap used by live overlays.
		ctx.lineCap = "round"
		// ghost preview of the links a drop would make
		if (app.candidate >= 0) {
			animating = true
			ctx.setLineDash([8 * px, 7 * px])
			ctx.lineDashOffset = (-flow / 25) * px
			ctx.strokeStyle = pal.focus
			ctx.lineWidth = Math.max(2.2, 1.6 * px)
			ctx.beginPath()
			for (const s of app.ghost) this.segment(s, app.candidate)
			ctx.stroke()
			ctx.setLineDash([])
		}

		// nodes: resting first, dragged ones on top
		let seen = 0
		let [sx0, sy0, sx1, sy1] = [Infinity, Infinity, -Infinity, -Infinity] // what is seen, in the world
		// far out, a node is a few pixels of flat colour: one path per colour draws all the plain ones
		const far = z <= 0.3 ? pal.colors.map(() => new Path2D()) : null
		const farDim = far && lit ? pal.colors.map(() => new Path2D()) : null
		let alpha = 1
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!g.alive(i) || g.flags[i] & F.Pinned) continue
			const r = g.radius(i)
			if (g.x[i] + r < L || g.x[i] - r > R || g.y[i] < T || g.y[i] > B) continue
			const dim = !!lit && i !== app.hoverNode && i !== app.candidate && !lit.nodes.has(i)
			const paths = dim ? farDim : far
			if (paths && !app.selNodes.has(i) && i !== app.candidate && !app.born.has(i)) {
				const path = paths[g.color[i] < paths.length ? g.color[i] : 0]
				path.moveTo(g.x[i] + r, g.y[i])
				path.arc(g.x[i], g.y[i], r, 0, Math.PI * 2)
			} else {
				const next = dim ? DIM : 1
				if (next !== alpha) ctx.globalAlpha = alpha = next
				this.node(i, t, false, px, z, dim)
			}
			if (g.x[i] + r > L + margin && g.x[i] - r < R - margin && g.y[i] > T + margin && g.y[i] < B - margin) {
				seen++
				sx0 = Math.min(sx0, g.x[i] - r)
				sx1 = Math.max(sx1, g.x[i] + r)
				sy0 = Math.min(sy0, g.y[i])
				sy1 = Math.max(sy1, g.y[i])
			}
		}
		if (farDim) {
			ctx.setTransform(...this.world)
			ctx.globalAlpha = DIM
			farDim.forEach((path, c) => {
				ctx.fillStyle = pal.colors[c]
				ctx.fill(path)
			})
		}
		if (alpha !== 1 || farDim) ctx.globalAlpha = 1
		if (far) {
			ctx.setTransform(...this.world)
			far.forEach((path, c) => {
				ctx.fillStyle = pal.colors[c]
				ctx.fill(path)
			})
		}
		// what is dragged is under the pointer; all of it a speck far out is as good as lost
		const speck = !!far && seen > 0 && (sx1 - sx0) * z < W / 3 && (sy1 - sy0) * z < H / 3
		this.lost = (seen < g.nodeCount || speck) && !app.dragging
		for (const i of app.selNodes) if (g.flags[i] & F.Pinned) this.node(i, t, true, px, z)
		const farNames = far ? this.farLabels(L, R, T, B, lit?.nodes) : undefined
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
				this.ring(mx, my, r, pal.error, 2 * px)
			} else if (f.k === "poof") {
				const r = 30 + 50 * p
				this.ring(f.x, f.y, r, pal.colors[f.c] ?? pal.colors[0], (3 * (1 - p) + 1) * px)
			} else if (f.k === "ring" && g.alive(f.i)) {
				this.ring(g.x[f.i], g.y[f.i], g.radius(f.i) + 6 + 14 * p, pal.accent, 3 * px)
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
		this.drawLinkLabels(t, ox, oy, hot, litLinks, farNames)
		this.animating = animating
	}
}
