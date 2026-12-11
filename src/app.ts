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
	readonly selLinks = new Set<number>()
	readonly view: View = { x: 0, y: 0, z: 1 }
	readonly fx: Fx[] = []
	/** Creation time per node, for the pop-in animation. */
	readonly born = new Map<number, number>()
	/** Recent blade positions (screen space), drawn as a fading trail. */
	readonly trail: { x: number; y: number; t: number }[] = []

	// transient interaction state, drawn by the renderer

	/** A node just placed and selected, not chosen since: a tap on empty space places the next one. */
	fresh = -1
	/** Nodes the view keeps in sight while they settle: a group after a link, a node being named. */
	follow: number[] = []
	hoverLink = -1
	/** The node under the mouse: named when zoomed too far out for labels. */
	hoverNode = -1
	candidate = -1
	ghost: number[] = []
	/** A drag or blade swipe is under way: it records its own undo step, so undo and redo wait. */
	dragging = false
	trashHot = false

	/** The simulation runs while awake; the frame loop puts it to sleep once still. */
	awake = false
	/** Something visible changed: draw a frame. */
	dirty = true
	/** Content or layout changed since the last save: other tabs' saves wait for it. */
	unsaved = false
	/** Only the view moved since the last save: kept with the next one. */
	viewMoved = false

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
			if (e === this.hoverLink) this.hoverLink = -1 // its slot goes to the next link made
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

	/** Listeners run after every change: of content, selection or view. Returns a way to stop listening. */
	listen(f: () => void) {
		this.listeners.add(f)
		return () => this.listeners.delete(f)
	}

	/** Notifies listeners; `content` false for a change that needs no saving (selection, theme, a load). */
	emit(content = true) {
		this.dirty = true
		if (content) this.unsaved = true
		for (const f of this.listeners) f()
	}

	/** The view moved: a frame, and the view goes with the next save. The user's own move ends following. */
	moved() {
		this.dirty = this.viewMoved = true
		this.follow = []
	}

	/** Eases the view toward the followed nodes when they drift off a `w`×`h` screen, if they fit there. */
	keepInView(w: number, h: number) {
		const { g, view: v } = this
		if (this.dragging) return
		const nodes = this.follow.filter((i) => g.alive(i))
		if (!nodes.length) return
		const [x0, y0, x1, y1] = g.bounds(nodes)
		const mx = (w / 2 - SAFE[0]) / v.z
		const my = (h / 2 - SAFE[1]) / v.z
		if (x1 - x0 > 2 * mx || y1 - y0 > 2 * my) return // too big to keep whole: leave the view be
		const dx = x0 < v.x - mx ? x0 - v.x + mx : x1 > v.x + mx ? x1 - v.x - mx : 0
		const dy = y0 < v.y - my ? y0 - v.y + my : y1 > v.y + my ? y1 - v.y - my : 0
		if (!dx && !dy) return
		v.x += dx * 0.1
		v.y += dy * 0.1
		this.dirty = this.viewMoved = true
	}

	/** Runs the simulation: around `nodes` if given (what changed), everywhere otherwise. */
	wake(nodes?: Iterable<number>) {
		this.awake = true
		this.dirty = true
		this.sim.stir(nodes)
	}

	doc(): Doc {
		return toDoc(this.g, this.view)
	}

	/** Cancels the gesture that recorded the last undo step: everything goes back, nothing to redo. */
	revert() {
		const d = this.history.drop()
		if (d) this.restore(d)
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
	 * Replaces everything with a document, without waking the simulation: a loaded layout stays as it was.
	 * `keep` keeps the view and the selected nodes that still exist (node ids are stable); link ids are not,
	 * so selected links are dropped. The caller emits.
	 */
	replace(doc: Doc, keep = false) {
		load(this.g, doc)
		this.sim.freeze() // a loaded layout stays as it was: only what changes later moves
		this.refit()
		if (doc.view && !keep) Object.assign(this.view, doc.view)
		for (const i of this.selNodes) if (!keep || !this.g.alive(i)) this.selNodes.delete(i)
		this.selLinks.clear()
		this.born.clear()
		this.candidate = this.hoverLink = this.hoverNode = this.fresh = -1
		this.follow = []
		this.editKey = "" // a title edit recorded against the old document goes on as its own step
		this.ghost = []
		this.dirty = true
	}

	/** Replaces the canvas with `doc`, as one undo step. */
	open(doc: Doc) {
		if (this.dragging) return
		this.commit()
		this.restore(doc)
	}

	/** Undo, redo or revert: back to a recorded state, which then settles where it likes. */
	private restore(d: Doc) {
		this.editKey = ""
		const before = shape(this.g)
		const titles = this.g.title.slice()
		this.replace(d, true)
		const after = shape(this.g)
		const changed: number[] = []
		for (let i = 0; i < Math.max(before.length, after.length) / 4; i++)
			for (let k = 0; k < 4; k++)
				if ((before[i * 4 + k] ?? Number.NaN) !== after[i * 4 + k]) {
					changed.push(i)
					break
				}
		this.wake(changed.filter((i) => this.g.alive(i)).concat(neighbours(this.g, changed)))
		// what came back is selected: a delete undone can be deleted again, or moved, at once
		const back = changed.filter((i) => this.g.alive(i) && !(before[i * 4] > 0))
		// unless it is another document: its ids name other nodes, so nothing in it is "back"
		let kept = 0
		let renamed = 0
		for (let i = 0; i < titles.length; i++)
			if (before[i * 4] > 0 && this.g.alive(i)) titles[i] === this.g.title[i] ? kept++ : renamed++
		if (renamed > 1 && renamed > kept) this.selNodes.clear()
		else if (back.length) {
			this.selNodes.clear()
			for (const i of back) this.selNodes.add(i)
		}
		this.emit()
	}

	undo() {
		if (this.dragging) return
		const d = this.history.undo(toDoc(this.g))
		if (d) this.restore(d)
	}

	redo() {
		if (this.dragging) return
		const d = this.history.redo(toDoc(this.g))
		if (d) this.restore(d)
	}

	/** Frames every node in a screen of `w`×`h` px, at most at natural size. */
	showAll(w: number, h: number, nodes?: Iterable<number>) {
		const [x0, y0, x1, y1] = this.g.bounds(nodes)
		if (x0 > x1) return
		const [px, py] = [SAFE[0] + 20, SAFE[1] + 32] // with room to spare
		this.view.x = (x0 + x1) / 2
		this.view.y = (y0 + y1) / 2
		this.view.z = clampZoom(Math.min(1, (w - px * 2) / (x1 - x0), (h - py * 2) / (y1 - y0)))
		this.moved()
	}

	/** As showAll, but legible: what does not fit at `z` opens on its busiest node, the rest a pan away. */
	glance(w: number, h: number, z: number) {
		this.showAll(w, h)
		if (this.view.z >= z) return
		const { g } = this
		let hub = -1
		for (let i = 0; i < g.nodeEnd; i++) if (g.alive(i) && (hub < 0 || g.degree[i] > g.degree[hub])) hub = i
		Object.assign(this.view, { x: g.x[hub], y: g.y[hub], z })
		this.moved()
	}

	/** Sizes every node to its content, e.g. once a font has loaded; returns those whose size changed. */
	refit() {
		const changed: number[] = []
		for (let i = 0; i < this.g.nodeEnd; i++) if (this.g.alive(i) && this.fit(i)) changed.push(i)
		this.dirty = true
		return changed
	}

	/** Sizes a node to its content; true if its size changed. */
	fit(i: number) {
		const g = this.g
		const w = g.hw[i]
		g.hh[i] = NODE_SIZE / 2
		g.hw[i] = Math.max(NODE_SIZE / 2, this.measure(g.title[i], g.icon[i]))
		return g.hw[i] !== w
	}

	/** Places a node and selects it; -1 if the canvas is full (LIMITS: a fuller one could not be loaded). */
	addNode(x: number, y: number) {
		if (this.g.nodeCount >= LIMITS.nodes) return -1
		this.commit()
		const i = this.g.addNode(x, y)
		this.born.set(i, now())
		this.wake([i]) // a linked node it was placed on makes room
		this.select([i])
		this.fresh = i
		this.editKey = `title:${i}` // naming it right away is part of placing it: one undo step
		this.emit()
		return i
	}

	/**
	 * Links each of `sources` to `target`. Newly linked nodes inherit the target's style once.
	 * `record` false: the caller already recorded undo history (a drag records once, before it moves).
	 */
	link(sources: Iterable<number>, target: number, record = true) {
		const g = this.g
		const t0 = now()
		const room = Math.max(0, LIMITS.links - g.linkCount)
		const added = [...sources].filter((s) => s !== target && g.linkBetween(s, target) < 0).slice(0, room)
		if (!added.length) return // nothing to link: no undo step, no effect
		if (record) this.commit()
		for (const s of added) {
			g.inherit(s, target)
			g.addLink(s, target, Link.Group)
			this.fx.push({ k: "link", a: s, b: target, t0, d: 450 })
		}
		this.fx.push({ k: "ring", i: target, t0, d: 320 })
		this.follow = this.sim.sync().groups.find((gr) => gr.nodes.includes(target))?.nodes ?? [target]
		// the target holds while what was linked finds its place around it: held, a light leaf just dropped
		// would shove a heavy hub across the canvas
		this.sim.plant([target], Number.POSITIVE_INFINITY) // until it all sleeps: a hold let go late pops
		this.wake([...added, target])
		this.emit()
	}

	/** Cuts a link (blade). The caller commits once per gesture. */
	cut(e: number) {
		this.tearFx(e)
		const ends = [this.g.a[e], this.g.b[e]]
		this.g.removeLink(e)
		this.selLinks.delete(e)
		if (e === this.hoverLink) this.hoverLink = -1
		this.wake(ends)
		this.emit()
	}

	deleteSelection(record = true) {
		if (!this.selNodes.size && !this.selLinks.size) return
		const g = this.g
		if (record) this.commit()
		for (const i of this.selNodes)
			this.fx.push({ k: "poof", x: g.x[i], y: g.y[i], c: g.color[i], t0: now(), d: 380 })
		const around = neighbours(g, this.selNodes) // what was linked to it closes the gap
		for (const e of this.selLinks) around.push(g.a[e], g.b[e])
		for (const e of this.selLinks) g.removeLink(e)
		g.removeNodes(this.selNodes)
		this.hoverLink = this.hoverNode = -1 // it may be gone, its slot free for the next one made
		this.selNodes.clear()
		this.selLinks.clear()
		this.wake(around.filter((i) => g.alive(i)))
		this.emit()
	}

	setColor(c: number) {
		const g = this.g
		if ([...this.selNodes].every((i) => g.color[i] === c && g.flags[i] & F.UserColor)) return
		this.commit()
		for (const i of this.selNodes) {
			this.g.color[i] = c
			this.g.flags[i] |= F.UserColor
		}
		this.emit()
	}

	setType(t: Link) {
		if ([...this.selLinks].every((e) => this.g.type[e] === t)) return
		this.commit()
		const ends: number[] = []
		for (const e of this.selLinks) {
			this.g.setType(e, t)
			ends.push(this.g.a[e], this.g.b[e])
		}
		this.wake(ends)
		this.emit()
	}

	flip() {
		if (![...this.selLinks].some((e) => this.g.type[e] === Link.Depends)) return
		this.commit()
		for (const e of this.selLinks) if (this.g.type[e] === Link.Depends) this.g.flip(e)
		this.emit()
	}

	setTitle(i: number, title: string) {
		const t = clip(title.trim(), LIMITS.title).trimEnd() // spaces around a name are typos; the field keeps them while typing
		if (this.g.title[i] === t) return
		this.commit(`title:${i}`)
		this.g.title[i] = t
		this.fit(i)
		this.wake([i])
		this.emit()
	}

	/** Where a title edit of node `i` begins: for `cancelTitle`. */
	markTitle(i: number) {
		return { title: this.g.title[i], pushes: this.history.pushes }
	}

	/** Takes a title edit back to its `mark`, with the undo step it recorded, if any: as if never typed. */
	cancelTitle(i: number, mark: { title: string; pushes: number }) {
		if (this.history.pushes > mark.pushes) return this.revert() // the step it recorded holds the title
		if (!this.g.alive(i) || this.g.title[i] === mark.title) return
		this.g.title[i] = mark.title // the edit went into an earlier step (naming a node just placed)
		this.fit(i)
		this.seal()
		this.wake([i])
		this.emit()
	}

	setIcon(i: number, icon: string) {
		const ic = icon.length <= LIMITS.icon ? icon : ""
		if (this.g.icon[i] === ic) return
		this.commit()
		this.g.icon[i] = ic
		this.fit(i)
		this.wake([i])
		this.emit()
	}

	setNote(i: number, note: string) {
		const n = clip(note, LIMITS.note)
		if (this.g.note[i] === n) return
		this.commit(`note:${i}`)
		this.g.note[i] = n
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
		this.emit(false)
	}

	/** Adds node `i` to the selection, last: a placed node stays in it (the keyboard's Shift+arrows). */
	extend(i: number) {
		this.seal()
		this.fresh = -1
		this.selNodes.delete(i)
		this.selNodes.add(i)
		this.emit(false)
	}

	toggleNode(i: number) {
		this.unfresh()
		if (!this.selNodes.delete(i)) this.selNodes.add(i)
		this.emit(false)
	}

	toggleLink(e: number) {
		this.unfresh()
		if (!this.selLinks.delete(e)) this.selLinks.add(e)
		this.emit(false)
	}

	get empty() {
		return this.g.nodeCount === 0
	}
}

/** Room kept at the screen's sides and at its top and bottom: for the corner buttons and the toolbar. */
export const SAFE = [40, 64] as const

const round = (v: number) => Math.round(v * 10) / 10
/** A 32-bit hash, as a fraction: sums of a few hardly ever collide. */
const mix = (v: number) => {
	let h = Math.imul(v ^ (v >>> 16), 0x45d9f3b)
	h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
	return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32
}

/** Per node: what the layout depends on (alive, x, y, half-width), to tell what an undo changed. */
function shape(g: Graph) {
	const s = new Float64Array(g.nodeEnd * 4)
	for (let i = 0; i < g.nodeEnd; i++) {
		s[i * 4] = g.alive(i) ? g.degree[i] + 1 : 0
		s[i * 4 + 1] = round(g.x[i]) // as a document stores it: a node moved less never counts as changed
		s[i * 4 + 2] = round(g.y[i])
		s[i * 4 + 3] = g.hw[i]
	}
	for (let e = 0; e < g.linkEnd; e++)
		if (g.linkAlive[e]) {
			// linked to whom, and how: a sum of hashes, which changes when the links do
			s[g.a[e] * 4] += mix(g.b[e] * 4 + g.type[e])
			s[g.b[e] * 4] += mix(g.a[e] * 4 + g.type[e])
		}
	return s
}

/** The nodes linked to any of `nodes`. */
function neighbours(g: Graph, nodes: Iterable<number>) {
	const set = new Set(nodes)
	const out: number[] = []
	for (let e = 0; e < g.linkEnd; e++)
		if (g.linkAlive[e]) {
			if (set.has(g.a[e])) out.push(g.b[e])
			if (set.has(g.b[e])) out.push(g.a[e])
		}
	return out
}
