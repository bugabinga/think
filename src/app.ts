import { type Config, config } from "./core/config"
import { clampZoom, type Doc, LIMITS, load, toDoc, type View } from "./core/doc"
import { F, Graph, Link, NODE_SIZE } from "./core/graph"
import { History } from "./core/history"
import { Simulation } from "./core/physics"

export type Fx =
	| { k: "tear"; ax: number; ay: number; bx: number; by: number; t0: number; d: number }
	| { k: "poof"; x: number; y: number; c: number; t0: number; d: number }
	| { k: "ring"; i: number; t0: number; d: number }
	| { k: "link"; a: number; b: number; t0: number; d: number }

/** Half width of a node's shape for its content; supplied by the view, which knows fonts. */
export type Measure = (title: string, icon: string) => number

export const now = () => performance.now()

/** At most `max` UTF-16 units, never ending in half a surrogate pair. */
const clip = (s: string, max: number) =>
	s.length <= max ? s : s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")

/**
 * Application state and every command that changes it. Input and UI call commands; the renderer reads state.
 * Each command records undo history, wakes the simulation and notifies listeners.
 */

export class App {
	readonly g = new Graph()
	readonly sim: Simulation
	readonly history = new History()
	readonly cfg: Config
	readonly selNodes = new Set<number>()
	/** A node just placed and selected, not chosen since: a tap on empty space places the next one. */
	fresh = -1
	readonly selLinks = new Set<number>()
	readonly view: View = { x: 0, y: 0, z: 1 }
	readonly fx: Fx[] = []
	/** Creation time per node, for the pop-in animation. */
	readonly born = new Map<number, number>()
	/** Recent blade positions (screen space), drawn as a fading trail. */
	readonly trail: { x: number; y: number; t: number }[] = []

	/** Transient interaction state, drawn by the renderer. */
	hoverLink = -1
	candidate = -1
	ghost: number[] = []
	/** A drag or blade swipe is under way: it records its own undo step, so undo and redo wait. */
	dragging = false
	trashHot = false

	/** The simulation runs while awake; the frame loop puts it to sleep once still. */
	awake = false
	/** Something visible changed: draw a frame. */
	dirty = true
	/** Content, view or layout changed since the last save. */
	unsaved = false

	private listeners = new Set<() => void>()
	private editKey = ""

	constructor(
		private measure: Measure,
		cfg: Partial<Config> = {},
	) {
		this.cfg = config(cfg)
		this.sim = new Simulation(this.g, this.cfg)
		this.sim.onTear = (e) => {
			this.tearFx(e)
			this.selLinks.delete(e)
			this.emit()
		}
	}

	private tearFx(e: number) {
		const { g } = this
		this.fx.push({
			k: "tear",
			ax: g.x[g.a[e]],
			ay: g.y[g.a[e]],
			bx: g.x[g.b[e]],
			by: g.y[g.b[e]],
			t0: now(),
			d: 420,
		})
	}

	/** Listeners run after every change: of content, selection or view. */
	listen(f: () => void) {
		this.listeners.add(f)
	}

	emit() {
		this.dirty = true
		this.unsaved = true
		for (const f of this.listeners) f()
	}

	wake() {
		this.awake = true
		this.dirty = true
		this.sim.stir()
	}

	doc(): Doc {
		return toDoc(this.g, this.view)
	}

	/** Cancels the gesture that recorded the last undo step: everything goes back, nothing to redo. */
	revert() {
		const d = this.history.drop()
		if (d) this.replace(d, true)
	}

	/** Ends a coalescing edit: the next change is its own undo step. */
	seal() {
		this.editKey = ""
	}

	/**
	 * Records the current state for undo, before a change. Calls with the same `coalesce` key in a row
	 * record once, so typing a title is one undo step.
	 */
	commit(coalesce = "") {
		if (coalesce && coalesce === this.editKey) return
		this.editKey = coalesce
		this.history.push(toDoc(this.g))
	}

	/**
	 * Replaces everything with a document. Undo and redo keep the view and the selected nodes that still exist
	 * (node ids are stable); link ids are not, so selected links are dropped.
	 */
	replace(doc: Doc, undoing = false) {
		load(this.g, doc)
		this.refit()
		if (doc.view && !undoing) Object.assign(this.view, doc.view)
		for (const i of this.selNodes) if (!undoing || !this.g.alive(i)) this.selNodes.delete(i)
		this.selLinks.clear()
		this.born.clear()
		this.candidate = -1
		this.ghost = []
		this.wake()
		this.emit()
	}

	undo() {
		if (this.dragging) return
		const d = this.history.undo(toDoc(this.g))
		this.editKey = ""
		if (d) this.replace(d, true)
	}

	redo() {
		if (this.dragging) return
		const d = this.history.redo(toDoc(this.g))
		this.editKey = ""
		if (d) this.replace(d, true)
	}

	/** Frames every node in a screen of `w`×`h` px, at most at natural size. */
	showAll(w: number, h: number) {
		const g = this.g
		let x0 = Infinity
		let y0 = Infinity
		let x1 = -Infinity
		let y1 = -Infinity
		for (let i = 0; i < g.nodeEnd; i++)
			if (g.alive(i)) {
				x0 = Math.min(x0, g.x[i] - g.hw[i])
				x1 = Math.max(x1, g.x[i] + g.hw[i])
				y0 = Math.min(y0, g.y[i] - g.hh[i])
				y1 = Math.max(y1, g.y[i] + g.hh[i])
			}
		if (x0 > x1) return
		const [px, py] = [60, 96] // clear of the corner buttons and the toolbar
		this.view.x = (x0 + x1) / 2
		this.view.y = (y0 + y1) / 2
		this.view.z = clampZoom(Math.min(1, (w - px * 2) / (x1 - x0), (h - py * 2) / (y1 - y0)))
		this.emit()
	}

	/** Re-measures every node, e.g. once a font has loaded. */
	refit() {
		for (let i = 0; i < this.g.nodeEnd; i++) if (this.g.alive(i)) this.fit(i)
		this.dirty = true
	}

	fit(i: number) {
		const g = this.g
		g.hh[i] = NODE_SIZE / 2
		g.hw[i] = Math.max(NODE_SIZE / 2, this.measure(g.title[i], g.icon[i]))
	}

	addNode(x: number, y: number) {
		this.commit()
		const i = this.g.addNode(x, y)
		this.born.set(i, now())
		this.select([i])
		this.fresh = i
		return i
	}

	/**
	 * Links each of `sources` to `target`. Newly linked nodes inherit the target's style once.
	 * `record` false: the caller already recorded undo history (a drag records once, before it moves).
	 */
	link(sources: Iterable<number>, target: number, record = true) {
		const g = this.g
		const t0 = now()
		if (record) this.commit()
		for (const s of sources) {
			if (g.linkBetween(s, target) >= 0) continue
			g.inherit(s, target)
			g.addLink(s, target, Link.Group)
			this.fx.push({ k: "link", a: s, b: target, t0, d: 450 })
		}
		this.fx.push({ k: "ring", i: target, t0, d: 320 })
		this.wake()
		this.emit()
	}

	/** Cuts a link (blade). The caller commits once per gesture. */
	cut(e: number) {
		this.tearFx(e)
		this.g.removeLink(e)
		this.selLinks.delete(e)
		this.wake()
		this.emit()
	}

	deleteSelection(record = true) {
		if (!this.selNodes.size && !this.selLinks.size) return
		const g = this.g
		if (record) this.commit()
		for (const i of this.selNodes)
			this.fx.push({ k: "poof", x: g.x[i], y: g.y[i], c: g.color[i], t0: now(), d: 380 })
		for (const e of this.selLinks) g.removeLink(e)
		g.removeNodes(this.selNodes)
		this.selNodes.clear()
		this.selLinks.clear()
		this.wake()
		this.emit()
	}

	setColor(c: number) {
		this.commit()
		for (const i of this.selNodes) {
			this.g.color[i] = c
			this.g.flags[i] |= F.UserColor
		}
		this.emit()
	}

	setType(t: Link) {
		this.commit()
		for (const e of this.selLinks) this.g.setType(e, t)
		this.wake()
		this.emit()
	}

	flip() {
		this.commit()
		for (const e of this.selLinks) if (this.g.type[e] === Link.Depends) this.g.flip(e)
		this.emit()
	}

	setTitle(i: number, title: string) {
		this.commit(`title:${i}`)
		this.g.title[i] = clip(title, LIMITS.title)
		this.fit(i)
		this.wake()
		this.emit()
	}

	setIcon(i: number, icon: string) {
		this.commit()
		this.g.icon[i] = icon.length <= LIMITS.icon ? icon : ""
		this.fit(i)
		this.wake()
		this.emit()
	}

	setNote(i: number, note: string) {
		this.commit(`note:${i}`)
		this.g.note[i] = clip(note, LIMITS.note)
		this.emit()
	}

	/** Adding to a selection: a fresh node isn't part of it. */
	private unfresh() {
		this.selNodes.delete(this.fresh)
		this.fresh = -1
	}

	select(nodes: Iterable<number>, links: Iterable<number> = []) {
		this.seal()
		this.fresh = -1
		this.selNodes.clear()
		this.selLinks.clear()
		for (const i of nodes) this.selNodes.add(i)
		for (const e of links) this.selLinks.add(e)
		this.emit()
	}

	toggleNode(i: number) {
		this.unfresh()
		if (!this.selNodes.delete(i)) this.selNodes.add(i)
		this.emit()
	}

	toggleLink(e: number) {
		this.unfresh()
		if (!this.selLinks.delete(e)) this.selLinks.add(e)
		this.emit()
	}

	get empty() {
		return this.g.nodeCount === 0
	}
}
