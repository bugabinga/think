import { type App, now } from "./app"
import { clampZoom, LIMITS } from "./core/doc"
import { F, type Graph } from "./core/graph"
import { type KeyHost, keyCommand } from "./keys"
import { speed, type Trail } from "./speed"
import { deleteSelected, toast, undoable } from "./ui/toast"
import type { Renderer } from "./view/render"

const LONG_PRESS = 430
/** Drag starts once the pointer moved this far (px): mouse, touch. */
const SLOP = [4, 9]
/** Most ms between the taps of a double tap. */
export const DOUBLE_TAP = 400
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
function toNode(g: Graph, i: number, x: number, y: number) {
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
function segmentsMeet(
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
	/** Links the blade cut, this gesture. */
	private cuts = 0
	private wheelAt = 0
	private wheelZooms = false
	trashShown = false
	private binnable = false
	/**
	 * Gaps to the nodes already within reach when the drag began: a node only becomes a target once the
	 * drag has closed in on it (halved the gap), so nudging a node in a crowd links nothing.
	 */
	private nearAtGrab = new Map<number, number>()
	/** How far (screen px) the drag has gone from where it began: a short one links nothing. */
	private travel = 0
	/** Links when the drag began: fewer at its end were torn on the way. */
	private linksAtGrab = 0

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
			app.moved() // the user's own view: it is saved, and the view stops following a group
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
		if (this.mode === "pinch") {
			if (this.pointers.size >= 2)
				this.startPinch() // a third finger stays down: pinch with the other two
			else {
				this.mode = this.pointers.size ? "dead" : null
				this.pinch = null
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
		if (e !== this.app.hoverLink || n !== this.app.hoverNode) {
			this.app.hoverLink = e
			this.app.hoverNode = n
			this.app.dirty = true
		}
	}

	cancel() {
		if (this.press) clearTimeout(this.press.timer)
		if (this.mode === "pan") this.r.canvas.style.cursor = this.space ? "grab" : ""
		if (this.mode === "drag") this.endDrag(true)
		else if (this.mode === "blade") this.endBlade(true)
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
		this.app.moved()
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

	/** Opens finding by name. */
	onFind = () => {}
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
			const i = this.place(w.x, w.y)
			if (i >= 0 && !pr.touch) this.onName(i) // on touch that would raise the keyboard at every tap
		}
	}

	/** A new node, or a word on why there is none. */
	private place(x: number, y: number) {
		const i = this.app.addNode(x, y)
		if (i < 0) toast(`This canvas is full: ${LIMITS.nodes.toLocaleString()} nodes at most.`)
		return i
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
		if (app.selLinks.size) app.select([...app.selNodes]) // a drag moves nodes: a drop on the bin takes no links
		// only what was loose when picked up can go in the bin: a link torn on the way never makes it binnable
		this.binnable = [...app.selNodes].every((s) => !app.g.degree[s])
		this.mode = "drag"
		app.dragging = true
		const g = app.g
		for (const s of app.selNodes) {
			g.flags[s] |= F.Pinned
			g.vx[s] = g.vy[s] = 0
		}
		this.last = this.r.toWorld(pr.sx, pr.sy)
		this.travel = 0
		this.linksAtGrab = app.g.linkCount
		this.nearAtGrab.clear()
		this.scanTargets(true)
		this.trail = [{ t: now(), x: pr.sx, y: pr.sy }]
		this.r.canvas.style.cursor = "grabbing"
		app.wake(app.selNodes)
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
		const pr = this.press as Press
		this.travel = Math.max(this.travel, Math.hypot(sx - pr.sx, sy - pr.sy))
		for (const s of app.selNodes) {
			g.x[s] += dx
			g.y[s] += dy
		}
		app.awake = app.dirty = true // the frame loop keeps them warm and refreshes the rest of the drag
	}

	/**
	 * One pass over the nodes near the dragged set. The nearest within snapping distance is the link candidate,
	 * with the dragged nodes that would link to it. All within twice that and not linked to the set hold still:
	 * they are what you aim at, and without this a target linked through a neighbour is pulled away.
	 */
	private scanTargets(atGrab = false) {
		const app = this.app
		const g = app.g
		const th = app.cfg.snap / app.view.z
		const reach = 2 * th
		// the selection in a coarse grid: each node then measures itself against the selected ones near it only
		let big = 0
		for (const s of app.selNodes) big = Math.max(big, g.radius(s))
		const size = 2 * big + reach
		const key = (cx: number, cy: number) => cx * 92821 + cy
		const cells = new Map<number, number[]>()
		for (const s of app.selNodes) {
			const k = key(Math.floor(g.x[s] / size), Math.floor(g.y[s] / size))
			const c = cells.get(k)
			c ? c.push(s) : cells.set(k, [s])
		}
		const [x0, y0, x1, y1] = g.bounds(app.selNodes)
		// neighbours of the set, wherever they are: one pass over the links
		const linked = new Uint8Array(g.nodeEnd)
		for (let e = 0; e < g.linkEnd; e++)
			if (g.linkAlive[e]) {
				if (app.selNodes.has(g.a[e])) linked[g.b[e]] = 1
				if (app.selNodes.has(g.b[e])) linked[g.a[e]] = 1
			}
		const grab = (this.press as Press).target
		let best = -1
		let bd = th
		let near = -1 // the target nearest the node in hand wins: it is where the eye is
		let nd = th
		for (let t = 0; t < g.nodeEnd; t++) {
			g.flags[t] &= ~F.Held
			if (!g.alive(t) || g.flags[t] & F.Pinned) continue
			const out = reach + g.radius(t)
			if (g.x[t] < x0 - out || g.x[t] > x1 + out || g.y[t] < y0 - out || g.y[t] > y1 + out) continue
			const r = Math.ceil(g.radius(t) / size) + 1
			const cx = Math.floor(g.x[t] / size)
			const cy = Math.floor(g.y[t] / size)
			let d = Infinity
			for (let i = cx - r; i <= cx + r; i++)
				for (let j = cy - r; j <= cy + r; j++)
					for (const s of cells.get(key(i, j)) ?? []) {
						d = Math.min(d, gap(g, s, t))
					}
			if (d >= reach) continue
			if (atGrab) {
				this.nearAtGrab.set(t, d)
				continue
			}
			const was = this.nearAtGrab.get(t)
			// not aimed at (yet). Near at the grab: only once the gap halved over a long drag, or closed (a short
			// drag in a crowd is tidying, not linking)
			if (this.travel < 24 || (was !== undefined && (d > was / 2 || (d > 0 && this.travel < 60)))) continue
			if (!linked[t]) g.flags[t] |= F.Held
			if (d < bd) {
				bd = d
				best = t
			}
			const dg = gap(g, grab, t)
			// a neighbour pulled along is near, but already linked: nothing to link it to
			if (dg < nd && g.linkBetween(grab, t) < 0) {
				nd = dg
				near = t
			}
		}
		if (near >= 0) best = near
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
		this.scanTargets()
		const linked = !this.binnable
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
		const t = now()
		this.trail.push({ t, ...this.screen })
		app.sim.yank = speed(this.trail, t) / app.cfg.tearSpeed
	}

	private endDrag(cancel: boolean) {
		const app = this.app
		const g = app.g
		this.refreshDrag() // the bin under the pointer at release counts, even before a frame showed it
		for (const s of app.selNodes) g.flags[s] &= ~F.Pinned
		for (let t = 0; t < g.nodeEnd; t++) g.flags[t] &= ~F.Held
		if (!cancel) app.sim.plant(app.selNodes)
		app.sim.yank = 0
		app.dragging = false
		this.mode = null
		this.r.canvas.style.cursor = ""
		if (!cancel) {
			if (app.trashHot) {
				deleteSelected(app, false)
			} else if (app.candidate >= 0) app.link(app.ghost, app.candidate, false)
			// a yank can tear links unseen: say so, with a way back (to before the drag: tearing was part of it)
			else undoable(app, 0, this.linksAtGrab - app.g.linkCount, "Tore")
		}
		app.candidate = -1
		app.ghost = []
		app.trashHot = false
		if (cancel) app.revert() // Escape or a second finger: the nodes go back where they were
		this.trashShown = false
		this.trash.classList.remove("show", "hot")
		app.wake(app.selNodes)
		app.emit()
	}

	private startBlade() {
		const pr = this.press as Press
		this.mode = "blade"
		this.app.dragging = true
		this.cuts = 0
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
			if (!this.cuts++) app.commit()
			app.cut(e)
		}
		this.bladeAt = { x: sx, y: sy }
		app.trail.push({ x: sx, y: sy, t: now() })
		app.dirty = true
	}

	/** `cancel` (Escape): the links cut go back, as a cancelled drag's nodes do. */
	private endBlade(cancel = false) {
		this.mode = null
		this.app.dragging = false
		if (cancel && this.cuts) this.app.revert()
		else if (this.cuts)
			undoable(this.app, 0, this.cuts) // a swipe can cut links unseen: say so, with a way back
		else if (this.press?.touch && !cancel && !this.panHinted) {
			this.panHinted = true // a one-finger swipe that cut nothing was likely meant to pan
			toast("Two fingers pan. One finger cuts links.")
		}
	}
	private panHinted = false

	/** Mouse wheel zooms; trackpad: pinch (ctrl+wheel) zooms, two-finger scroll pans. */
	private wheel(ev: WheelEvent) {
		ev.preventDefault()
		const app = this.app
		const v = app.view
		const lines = ev.deltaMode === 1
		// one gesture, one meaning: its first event decides whether it zooms (a wheel) or pans (a trackpad)
		const t = now()
		if (t - this.wheelAt > 150) this.wheelZooms = lines || (ev.deltaX === 0 && Math.abs(ev.deltaY) >= 50)
		this.wheelAt = t
		if (ev.ctrlKey || this.wheelZooms) {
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
		if (ev.code === "Space") {
			ev.preventDefault() // held: the pointer pans
			if (!ev.repeat && !this.space) {
				this.space = true
				if (!this.mode) this.r.canvas.style.cursor = "grab"
			}
		} else if (ev.key === "Escape") {
			if (this.mode) this.cancel()
			app.select([])
		} else if (this.mode && this.mode !== "pan") {
			// mid-gesture the gesture owns the canvas
		} else if (keyCommand(app, ev, this.keyHost)) ev.preventDefault()
	}

	/** What key commands may ask of this side. */
	private keyHost: KeyHost = (() => {
		const input = this
		return {
			get w() {
				return input.r.w
			},
			get h() {
				return input.r.h
			},
			place: (x, y) => input.place(x, y),
			name: (i, text) => input.onName(i, text),
			open: (i) => input.onOpen(i),
			find: () => input.onFind(),
		}
	})()
}
