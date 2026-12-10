import { type App, now } from "./app"
import { clampZoom } from "./core/doc"
import { F, type Graph } from "./core/graph"
import { speed, type Trail } from "./speed"
import type { Renderer } from "./view/render"

const LONG_PRESS = 430
/** Drag starts once the pointer moved this far (px): mouse, touch. */
const SLOP = [4, 9]
/** A second tap within this many ms is a double tap. */
const DOUBLE_TAP = 400
const TRASH_R = 64

/** Distance from a point to a segment. */
function toSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
	const dx = bx - ax
	const dy = by - ay
	const l = dx * dx + dy * dy
	let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0
	t = Math.max(0, Math.min(1, t))
	return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}

/** Distance from a point to a node's outline (negative inside). Nodes are stadiums: circles stretched wide. */
export function toNode(g: Graph, i: number, x: number, y: number) {
	const flat = g.hw[i] - g.hh[i]
	return toSegment(x, y, g.x[i] - flat, g.y[i], g.x[i] + flat, g.y[i]) - g.hh[i]
}

/** Gap between two nodes' outlines, approximating both as stadiums. */
function gap(g: Graph, i: number, j: number) {
	const fi = g.hw[i] - g.hh[i]
	const fj = g.hw[j] - g.hh[j]
	// closest x on each node's centre segment to the other node
	const xi = Math.max(g.x[i] - fi, Math.min(g.x[i] + fi, g.x[j]))
	const xj = Math.max(g.x[j] - fj, Math.min(g.x[j] + fj, xi))
	return Math.max(0, Math.hypot(xi - xj, g.y[i] - g.y[j]) - g.hh[i] - g.hh[j])
}

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
	(bx - ax) * (cy - ay) - (by - ay) * (cx - ax)

/** Whether segment 1-2 crosses or touches segment 3-4 (collinear overlap ignored). */
export function segmentsMeet(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	x3: number,
	y3: number,
	x4: number,
	y4: number,
) {
	const d1 = cross(x3, y3, x4, y4, x1, y1)
	const d2 = cross(x3, y3, x4, y4, x2, y2)
	const d3 = cross(x1, y1, x2, y2, x3, y3)
	const d4 = cross(x1, y1, x2, y2, x4, y4)
	if (d1 === 0 && d2 === 0) return false
	return d1 * d2 <= 0 && d3 * d4 <= 0
}

interface Press {
	id: number
	sx: number
	sy: number
	kind: "node" | "link" | null
	target: number
	shift: boolean
	long: boolean
	touch: boolean
	timer: number
}

type Mode = "press" | "drag" | "blade" | "pan" | "pinch" | "dead" | null

/**
 * Pointer, wheel and keyboard gestures. One finger or the mouse: tap, drag, blade, long-press.
 * Two fingers: pinch and pan. Space-drag or middle/right drag: pan.
 */
export class Input {
	private pointers = new Map<number, { x: number; y: number }>()
	private mode: Mode = null
	private press: Press | null = null
	private pinch: { d0: number; z0: number; wx: number; wy: number } | null = null
	private space = false
	private last = { x: 0, y: 0 }
	private screen = { x: 0, y: 0 }
	/** Recent drag positions on screen, for the pointer speed. */
	private trail: Trail = []
	private bladeAt = { x: 0, y: 0 }
	private cutting = false
	trashShown = false

	constructor(
		private app: App,
		private r: Renderer,
		private trash: HTMLElement,
	) {
		const c = r.canvas
		c.addEventListener("pointerdown", (e) => this.down(e))
		c.addEventListener("pointermove", (e) => this.move(e))
		c.addEventListener("pointerup", (e) => this.up(e))
		c.addEventListener("pointercancel", (e) => this.up(e))
		c.addEventListener("contextmenu", (e) => e.preventDefault())
		c.addEventListener("wheel", (e) => this.wheel(e), { passive: false })
		document.addEventListener("gesturestart", (e) => e.preventDefault())
		addEventListener("keydown", (e) => this.key(e))
		addEventListener("keyup", (e) => {
			if (e.code === "Space") {
				this.space = false
				if (this.mode !== "pan") c.style.cursor = ""
			}
		})
		addEventListener("blur", () => {
			this.space = false
			if (this.mode !== "pan") c.style.cursor = ""
		})
	}

	private hitNode(x: number, y: number, slop: number) {
		const g = this.app.g
		for (let i = g.nodeEnd - 1; i >= 0; i--) if (g.alive(i) && toNode(g, i, x, y) <= slop) return i
		return -1
	}

	private hitLink(x: number, y: number, tol: number) {
		const g = this.app.g
		let best = -1
		let bd = tol
		for (let e = 0; e < g.linkEnd; e++) {
			if (!g.linkAlive[e]) continue
			const d = toSegment(x, y, g.x[g.a[e]], g.y[g.a[e]], g.x[g.b[e]], g.y[g.b[e]])
			if (d < bd) {
				bd = d
				best = e
			}
		}
		return best
	}

	private down(ev: PointerEvent) {
		const c = this.r.canvas
		// a press on the canvas ends editing in a field (the namer, the sheet); on touch, the emulated mouse
		// events that would move focus again later are suppressed, so a field the tap opens keeps it
		;(document.activeElement as HTMLElement | null)?.blur()
		if (ev.pointerType !== "mouse") ev.preventDefault()
		try {
			c.setPointerCapture(ev.pointerId)
		} catch {}
		this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
		if (this.pointers.size === 2) {
			this.cancel()
			this.startPinch()
			return
		}
		if (this.pointers.size > 2 || this.mode === "dead" || this.mode === "pinch") return
		if (ev.button === 1 || ev.button === 2 || this.space) {
			this.mode = "pan"
			c.style.cursor = "grabbing"
			return
		}
		if (ev.button !== 0) return
		const w = this.r.toWorld(ev.clientX, ev.clientY)
		const touch = ev.pointerType !== "mouse"
		const z = this.app.view.z
		let kind: Press["kind"] = null
		let target = this.hitNode(w.x, w.y, (touch ? 10 : 3) / z)
		if (target >= 0) kind = "node"
		else {
			target = this.hitLink(w.x, w.y, (touch ? 14 : 8) / z)
			if (target >= 0) kind = "link"
		}
		this.press = {
			id: ev.pointerId,
			sx: ev.clientX,
			sy: ev.clientY,
			kind,
			target,
			shift: ev.shiftKey,
			long: false,
			touch,
			timer: 0,
		}
		if (kind) this.press.timer = window.setTimeout(() => this.longPress(), LONG_PRESS)
		this.mode = "press"
	}

	private move(ev: PointerEvent) {
		const p = this.pointers.get(ev.pointerId)
		if (!p) {
			this.hover(ev)
			return
		}
		const dx = ev.clientX - p.x
		const dy = ev.clientY - p.y
		p.x = ev.clientX
		p.y = ev.clientY
		const app = this.app
		if (this.mode === "pinch") return this.updatePinch()
		if (this.mode === "pan") {
			app.view.x -= dx / app.view.z
			app.view.y -= dy / app.view.z
			app.dirty = true
			return
		}
		const pr = this.press
		if (!pr || ev.pointerId !== pr.id) return
		if (this.mode === "press") {
			if (Math.hypot(ev.clientX - pr.sx, ev.clientY - pr.sy) <= SLOP[pr.touch ? 1 : 0]) return
			clearTimeout(pr.timer)
			if (pr.kind === "node") this.startDrag()
			else this.startBlade()
		}
		if (this.mode === "drag") this.dragMove(ev.clientX, ev.clientY)
		else if (this.mode === "blade") this.bladeMove(ev.clientX, ev.clientY)
	}

	private up(ev: PointerEvent) {
		if (!this.pointers.delete(ev.pointerId)) return
		const cancel = ev.type === "pointercancel"
		const app = this.app
		if (this.mode === "pinch") {
			if (this.pointers.size >= 2)
				this.startPinch() // a third finger stays down: pinch with the other two
			else {
				this.mode = this.pointers.size ? "dead" : null
				this.pinch = null
				app.moved()
			}
			return
		}
		if (this.mode === "dead") {
			if (!this.pointers.size) this.mode = null
			return
		}
		if (this.mode === "pan") {
			this.mode = null
			this.r.canvas.style.cursor = this.space ? "grab" : ""
			app.moved()
			return
		}
		const pr = this.press
		if (!pr || ev.pointerId !== pr.id) return
		clearTimeout(pr.timer)
		if (this.mode === "press" && !cancel) this.tap(pr)
		else if (this.mode === "drag") this.endDrag(cancel)
		else if (this.mode === "blade") this.endBlade()
		this.press = null
		this.mode = null
	}

	private hover(ev: PointerEvent) {
		if (ev.pointerType !== "mouse" || this.mode || this.space) return
		const w = this.r.toWorld(ev.clientX, ev.clientY)
		const z = this.app.view.z
		const n = this.hitNode(w.x, w.y, 3 / z)
		const e = n >= 0 ? -1 : this.hitLink(w.x, w.y, 8 / z)
		this.r.canvas.style.cursor = n >= 0 ? "grab" : e >= 0 ? "pointer" : ""
		if (e !== this.app.hoverLink) {
			this.app.hoverLink = e
			this.app.dirty = true
		}
	}

	cancel() {
		if (this.press) clearTimeout(this.press.timer)
		if (this.mode === "pan") this.r.canvas.style.cursor = this.space ? "grab" : ""
		if (this.mode === "drag") this.endDrag(true)
		else if (this.mode === "blade") this.endBlade()
		this.press = null
		this.mode = null
	}

	private startPinch() {
		const [a, b] = [...this.pointers.values()]
		const w = this.r.toWorld((a.x + b.x) / 2, (a.y + b.y) / 2)
		this.pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: this.app.view.z, wx: w.x, wy: w.y }
		this.mode = "pinch"
	}

	private updatePinch() {
		const [a, b] = [...this.pointers.values()]
		const p = this.pinch
		if (!p) return
		const v = this.app.view
		v.z = clampZoom((p.z0 * Math.hypot(a.x - b.x, a.y - b.y)) / p.d0)
		v.x = p.wx - ((a.x + b.x) / 2 - this.r.w / 2) / v.z
		v.y = p.wy - ((a.y + b.y) / 2 - this.r.h / 2) / v.z
		this.app.dirty = true
	}

	private longPress() {
		const pr = this.press
		if (!pr || this.mode !== "press") return
		pr.long = true
		if (pr.kind === "node") {
			this.app.toggleNode(pr.target)
			this.app.fx.push({ k: "ring", i: pr.target, t0: now(), d: 300 })
		} else this.app.toggleLink(pr.target)
		navigator.vibrate?.(12)
	}

	/** Opens a node for editing: a double tap or click on it. */
	onOpen = (_node: number) => {}
	/** Names a node in place, starting with `text` if given: just placed, tapped while selected, or typed on. */
	onName = (_node: number, _text?: string) => {}
	private lastTap = { node: -1, t: 0 }

	private tap(pr: Press) {
		const app = this.app
		if (pr.long) return
		if (pr.kind === "node" && !pr.shift) {
			const again = this.lastTap.node === pr.target && now() - this.lastTap.t < DOUBLE_TAP
			const chosen = app.selNodes.size === 1 && app.selNodes.has(pr.target) && !app.selLinks.size
			this.lastTap = { node: again ? -1 : pr.target, t: now() }
			app.select([pr.target])
			if (again) this.onOpen(pr.target)
			else if (chosen) this.onName(pr.target) // at once: iOS raises a keyboard only within the tap
		} else if (pr.kind === "node") app.toggleNode(pr.target)
		else if (pr.kind === "link") pr.shift ? app.toggleLink(pr.target) : app.select([], [pr.target])
		else if ((app.selNodes.size || app.selLinks.size) && !app.selNodes.has(app.fresh)) app.select([])
		else {
			const w = this.r.toWorld(pr.sx, pr.sy)
			const i = app.addNode(w.x, w.y)
			if (!pr.touch) this.onName(i) // on touch that would raise the keyboard at every tap
		}
	}

	private startDrag() {
		const app = this.app
		const pr = this.press as Press
		if (!app.selNodes.has(pr.target)) {
			if (!(pr.shift || pr.long)) app.select([pr.target])
			else app.toggleNode(pr.target)
		}
		app.commit()
		app.fresh = -1
		this.mode = "drag"
		app.dragging = true
		const g = app.g
		for (const s of app.selNodes) {
			g.flags[s] |= F.Pinned
			g.vx[s] = g.vy[s] = 0
		}
		this.last = this.r.toWorld(pr.sx, pr.sy)
		this.trail = [{ t: performance.now(), x: pr.sx, y: pr.sy }]
		this.r.canvas.style.cursor = "grabbing"
		app.wake()
		app.emit()
	}

	private dragMove(sx: number, sy: number) {
		const app = this.app
		const g = app.g
		const w = this.r.toWorld(sx, sy)
		const dx = w.x - this.last.x
		const dy = w.y - this.last.y
		this.last = w
		this.screen = { x: sx, y: sy }
		for (const s of app.selNodes) {
			g.x[s] += dx
			g.y[s] += dy
		}
		app.wake() // the frame loop refreshes the rest of the drag
	}

	/**
	 * One pass over the nodes near the dragged set. The nearest within snapping distance is the link candidate,
	 * with the dragged nodes that would link to it. All within twice that and not linked to the set hold still:
	 * they are what you aim at, and without this a target linked through a neighbour is pulled away.
	 */
	private scanTargets() {
		const app = this.app
		const g = app.g
		const th = app.cfg.snap / app.view.z
		const reach = 2 * th
		let x0 = Number.POSITIVE_INFINITY
		let x1 = Number.NEGATIVE_INFINITY
		let y0 = Number.POSITIVE_INFINITY
		let y1 = Number.NEGATIVE_INFINITY
		for (const s of app.selNodes) {
			x0 = Math.min(x0, g.x[s] - g.hw[s])
			x1 = Math.max(x1, g.x[s] + g.hw[s])
			y0 = Math.min(y0, g.y[s] - g.hh[s])
			y1 = Math.max(y1, g.y[s] + g.hh[s])
		}
		let best = -1
		let bd = th
		for (let t = 0; t < g.nodeEnd; t++) {
			g.flags[t] &= ~F.Held
			if (!g.alive(t) || g.flags[t] & F.Pinned) continue
			if (
				g.x[t] + g.hw[t] < x0 - reach ||
				g.x[t] - g.hw[t] > x1 + reach ||
				g.y[t] + g.hh[t] < y0 - reach ||
				g.y[t] - g.hh[t] > y1 + reach
			)
				continue
			let d = Number.POSITIVE_INFINITY
			let linked = false
			for (const s of app.selNodes) {
				d = Math.min(d, gap(g, s, t))
				linked ||= g.linkBetween(s, t) >= 0
			}
			if (d >= reach) continue
			if (!linked) g.flags[t] |= F.Held
			if (d < bd) {
				bd = d
				best = t
			}
		}
		app.ghost = best >= 0 ? [...app.selNodes].filter((s) => g.linkBetween(s, best) < 0) : []
		app.candidate = app.ghost.length ? best : -1
	}

	/**
	 * Called every frame of a drag: link candidate and targets that hold still, the bin (shown while dragging
	 * an unlinked selection; a drop over it deletes) and the pointer speed (for tearing).
	 */
	refreshDrag() {
		if (this.mode !== "drag") return
		const app = this.app
		const g = app.g
		this.scanTargets()
		let linked = false
		for (const s of app.selNodes)
			if (g.degree[s]) {
				linked = true
				break
			}
		const hot =
			!linked && Math.hypot(this.screen.x - this.r.w / 2, this.screen.y - (this.r.h - TRASH_R)) < TRASH_R
		if (!linked !== this.trashShown) {
			this.trashShown = !linked
			this.trash.classList.toggle("show", this.trashShown)
		}
		if (hot !== app.trashHot) {
			app.trashHot = hot
			this.trash.classList.toggle("hot", hot)
			if (hot) navigator.vibrate?.(8)
		}
		if (hot) {
			app.candidate = -1
			app.ghost = []
		}
		const t = performance.now()
		this.trail.push({ t, ...this.screen })
		app.sim.yank = speed(this.trail, t) / app.cfg.tearSpeed
	}

	private endDrag(cancel: boolean) {
		const app = this.app
		const g = app.g
		this.refreshDrag() // the bin under the pointer at release counts, even before a frame showed it
		for (const s of app.selNodes) g.flags[s] &= ~F.Pinned
		for (let t = 0; t < g.nodeEnd; t++) g.flags[t] &= ~F.Held
		app.sim.yank = 0
		app.dragging = false
		this.mode = null
		this.r.canvas.style.cursor = ""
		if (!cancel) {
			if (app.trashHot) app.deleteSelection(false)
			else if (app.candidate >= 0) app.link(app.ghost, app.candidate, false)
		}
		app.candidate = -1
		app.ghost = []
		app.trashHot = false
		if (cancel) app.revert() // Escape or a second finger: the nodes go back where they were
		this.trashShown = false
		this.trash.classList.remove("show", "hot")
		app.wake()
		app.emit()
	}

	private startBlade() {
		const pr = this.press as Press
		this.mode = "blade"
		this.app.dragging = true
		this.cutting = false
		this.bladeAt = { x: pr.sx, y: pr.sy }
		this.app.trail.push({ x: pr.sx, y: pr.sy, t: now() })
	}

	private bladeMove(sx: number, sy: number) {
		const app = this.app
		const g = app.g
		const a = this.r.toWorld(this.bladeAt.x, this.bladeAt.y)
		const b = this.r.toWorld(sx, sy)
		for (let e = 0; e < g.linkEnd; e++) {
			if (!g.linkAlive[e]) continue
			if (!segmentsMeet(a.x, a.y, b.x, b.y, g.x[g.a[e]], g.y[g.a[e]], g.x[g.b[e]], g.y[g.b[e]])) continue
			if (!this.cutting) {
				app.commit()
				this.cutting = true
			}
			app.cut(e)
		}
		this.bladeAt = { x: sx, y: sy }
		app.trail.push({ x: sx, y: sy, t: now() })
		app.dirty = true
	}

	private endBlade() {
		this.mode = null
		this.app.dragging = false
	}

	/** Mouse wheel zooms; trackpad: pinch (ctrl+wheel) zooms, two-finger scroll pans. */
	private wheel(ev: WheelEvent) {
		ev.preventDefault()
		const app = this.app
		const v = app.view
		const lines = ev.deltaMode === 1
		const mouseWheel = lines || (ev.deltaX === 0 && Math.abs(ev.deltaY) >= 50)
		if (ev.ctrlKey || mouseWheel) {
			const d = ev.deltaY * (lines ? 33 : 1)
			const w = this.r.toWorld(ev.clientX, ev.clientY)
			v.z = clampZoom(v.z * Math.exp(-d * (ev.ctrlKey ? 0.012 : 0.0015)))
			v.x = w.x - (ev.clientX - this.r.w / 2) / v.z
			v.y = w.y - (ev.clientY - this.r.h / 2) / v.z
		} else {
			v.x += ev.deltaX / v.z
			v.y += ev.deltaY / v.z
		}
		// the view is not content: no emit (no UI to update), just a frame and a save later
		app.moved()
	}

	private key(ev: KeyboardEvent) {
		// focus, not the event's target: a field may hand its key on by giving up focus (see Namer)
		const t = document.activeElement as HTMLElement | null
		if (t?.closest?.("input,textarea,[contenteditable]")) return
		const app = this.app
		const mod = ev.metaKey || ev.ctrlKey
		// in the sheet only shortcuts with Ctrl/Cmd are global; a focused control keeps the keys that activate it
		if (!mod && t?.closest?.(".sheet")) return
		if ((ev.key === " " || ev.key === "Enter") && t?.closest?.("button,a,[tabindex]")) return
		const k = ev.key.toLowerCase()
		// mid-gesture the gesture owns the canvas: only Escape (cancel) and Space (pan) apply
		if (this.mode && this.mode !== "pan" && k !== "escape" && ev.code !== "Space") return
		const one =
			app.selNodes.size === 1 && !app.selLinks.size ? (app.selNodes.values().next().value as number) : -1
		const printable = ev.key.length === 1 && ev.key !== " " && !mod && !ev.altKey
		if (one >= 0 && printable && !app.g.title[one]) {
			ev.preventDefault() // typing on an untitled node names it
			this.onName(one, ev.key)
		} else if (one >= 0 && ev.key === "F2") {
			ev.preventDefault() // rename in place
			this.onName(one)
		} else if (one >= 0 && ev.key === "Enter") {
			ev.preventDefault()
			this.onOpen(one)
		} else if (ev.code === "Space") {
			ev.preventDefault()
			if (!ev.repeat && !this.space) {
				this.space = true
				if (!this.mode) this.r.canvas.style.cursor = "grab"
			}
		} else if (mod && k === "z") {
			ev.preventDefault()
			ev.shiftKey ? app.redo() : app.undo()
		} else if (mod && k === "y") {
			ev.preventDefault()
			app.redo()
		} else if (mod && k === "a") {
			ev.preventDefault()
			const all: number[] = []
			for (let i = 0; i < app.g.nodeEnd; i++) if (app.g.alive(i)) all.push(i)
			app.select(all)
		} else if ((k === "delete" || k === "backspace") && !app.dragging) {
			ev.preventDefault()
			app.deleteSelection()
		} else if (k === "home") {
			ev.preventDefault()
			app.showAll(this.r.w, this.r.h)
		} else if (k === "escape") {
			if (this.mode) this.cancel()
			app.select([])
		} else if (k === "n" && !mod && !ev.altKey) {
			ev.preventDefault()
			this.onName(app.addNode(...this.freeSpot()))
		} else if (k.startsWith("arrow") && !mod) {
			ev.preventDefault()
			this.step(k.slice(5) as "left" | "right" | "up" | "down", ev.shiftKey)
		} else if (k === "l" && !mod && !ev.altKey && app.selNodes.size > 1) {
			ev.preventDefault() // link the selection to the node selected last
			const sel = [...app.selNodes]
			const target = sel.pop() as number
			app.link(sel, target)
		}
	}

	/** A place near the middle of the screen where a new node overlaps none. */
	private freeSpot(): [number, number] {
		const { g, view } = this.app
		for (let k = 0; ; k++) {
			// a spiral outward from the centre, one node apart
			const a = k * 2.4
			const x = view.x + Math.cos(a) * 30 * Math.sqrt(k)
			const y = view.y + Math.sin(a) * 30 * Math.sqrt(k)
			let free = true
			for (let i = 0; i < g.nodeEnd && free; i++)
				if (g.alive(i) && Math.abs(g.x[i] - x) < g.hw[i] + 40 && Math.abs(g.y[i] - y) < g.hh[i] + 40)
					free = false
			if (free || k > 400) return [x, y]
		}
	}

	/** Moves the selection to the nearest node in a direction (`extend`: adds it), and keeps it in view. */
	private step(dir: "left" | "right" | "up" | "down", extend = false) {
		const app = this.app
		const { g, view } = app
		const [dx, dy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir]
		const from = [...app.selNodes].pop() // the node selected last: where the keyboard is
		const fx = from === undefined ? view.x : g.x[from]
		const fy = from === undefined ? view.y : g.y[from]
		let best = -1
		let bs = Infinity
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!g.alive(i) || i === from || (extend && app.selNodes.has(i))) continue
			const along = (g.x[i] - fx) * dx + (g.y[i] - fy) * dy
			const across = Math.abs((g.x[i] - fx) * dy - (g.y[i] - fy) * dx)
			if (from !== undefined && along <= 0) continue
			const score = Math.abs(along) + 2 * across
			if (score < bs) {
				bs = score
				best = i
			}
		}
		if (best < 0) return
		if (extend) {
			app.selNodes.delete(best)
			app.toggleNode(best) // added last: the next step goes on from it
		} else app.select([best])
		const mx = this.r.w / 2 / view.z - 80
		const my = this.r.h / 2 / view.z - 100
		if (Math.abs(g.x[best] - view.x) > mx || Math.abs(g.y[best] - view.y) > my) {
			view.x = g.x[best]
			view.y = g.y[best]
			app.moved()
		}
	}
}
