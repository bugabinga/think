import { type Config, config } from "./core/config"
import { clampZoom, type Doc, LIMITS, load, toDoc, type View } from "./core/doc"
import { F, Graph, Link, NODE_SIZE } from "./core/graph"
import { History } from "./core/history"
import { Simulation } from "./core/physics"
import { Spotlight } from "./core/spotlight"

export type Fx =
	| { k: "tear"; ax: number; ay: number; bx: number; by: number; t0: number; d: number }
	| { k: "poof"; x: number; y: number; c: number; t0: number; d: number }
	| { k: "ring"; i: number; t0: number; d: number }
	| { k: "link"; a: number; b: number; t0: number; d: number }

/** Effect of a notification on ordinary relation ink; other listeners still see every edit. */
type InkChange = "geometry" | "selection" | "overlay"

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
	readonly spotlight = new Spotlight(this.g)
	readonly sim: Simulation
	readonly #steps = new History<Snapshot>()
	readonly history = this.#steps.status()
	/** Collaboration records entity continuity through undo and only shares deliberately torn links. */
	roomEditing = false
	#linkRevision = -1
	#links?: Doc["links"]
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

	/** Nodes the view keeps in sight while they settle: a group after a link. */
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
	/** The saved canvas is in: what the canvas took before would be lost to it, so it takes nothing. */
	ready = false
	/** Something visible changed: draw a frame. */
	dirty = true
	/** Content or layout changed since the last save: other tabs' saves wait for it. */
	unsaved = false
	/** Only the view moved since the last save: kept with the next one. */
	viewMoved = false

	private listeners = new Set<(change: InkChange, content: boolean) => void>()
	private editKey = ""
	/** Which canvas is shown (see Snapshot). */
	private canvas = 0

	constructor(cfg: Partial<Config> = {}) {
		this.cfg = config(cfg)
		this.sim = new Simulation(this.g, this.cfg)
		this.sim.onTear = (e) => {
			if (this.roomEditing && !this.dragging) {
				this.g.protectTear(e)
				return
			}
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
	listen(f: (change: InkChange, content: boolean) => void) {
		this.listeners.add(f)
		return () => this.listeners.delete(f)
	}

	/** Notifies listeners; `content` false for a change that needs no saving (selection, theme, a load). */
	emit(content = true, change: InkChange = "geometry") {
		this.dirty = true
		if (this.spotlight.depth && (!this.selNodes.size || this.selLinks.size)) this.spotlight.clear()
		if (content) this.unsaved = true
		for (const f of this.listeners) f(change, content)
	}

	/** The view moved: a frame, and the view goes with the next save. The user's own move ends following. */
	moved() {
		this.dirty = this.viewMoved = true
		this.follow = []
	}

	/** Eases the view toward the followed nodes when they drift off a `w`×`h` screen, if they fit there. */
	keepInView(w: number, h: number, ease = 0.1) {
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
		v.x += dx * ease
		v.y += dy * ease
		this.dirty = this.viewMoved = true
	}

	/** Runs the simulation: around `nodes` if given (what changed; see Simulation.stir), everywhere otherwise. */
	wake(nodes?: Iterable<number>, near = true) {
		this.awake = true
		this.dirty = true
		this.sim.stir(nodes, near)
	}

	doc(): Doc {
		return toDoc(this.g, this.view)
	}

	/** Cancels the gesture that recorded the last undo step: everything goes back, nothing to redo. */
	revert() {
		const d = this.#steps.drop()
		if (d) this.restore(d, d.branchFrom)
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
		this.#steps.push(this.#snapshot())
	}

	/**
	 * Replaces everything with a document, without waking the simulation: a loaded layout stays as it was.
	 * `keep` keeps the view and the selected nodes that still exist (node ids are stable); link ids are not,
	 * so selected links are dropped. The caller emits.
	 */
	replace(doc: Doc, keep = false) {
		if (!keep) this.spotlight.clear()
		this.#links = undefined
		load(this.g, doc)
		this.sim.freeze() // a loaded layout stays as it was: only what changes later moves
		if (doc.view && !keep) Object.assign(this.view, doc.view)
		for (const i of this.selNodes) if (!keep || !this.g.alive(i)) this.selNodes.delete(i)
		this.selLinks.clear()
		this.born.clear()
		this.candidate = this.hoverLink = this.hoverNode = -1
		this.follow = []
		this.editKey = "" // a title edit recorded against the old document goes on as its own step
		this.ghost = []
		this.dirty = true
	}

	/** Replaces the canvas with `doc`, another one, as one undo step. */
	open(doc: Doc) {
		if (this.dragging) return
		this.commit()
		this.restore({ ...doc, canvas: ++canvases, warm: [] })
	}

	/** Records `doc`, another canvas, as the oldest undo step. */
	base(doc: Doc) {
		this.#steps.base({ ...structuredClone(doc), canvas: ++canvases, warm: [] })
	}

	#snapshot(): Snapshot {
		const doc = toDoc(this.g, this.view, this.#linkRevision === this.g.topology ? this.#links : undefined)
		this.#linkRevision = this.g.topology
		this.#links = doc.links
		const snapshot: Snapshot = { ...doc, canvas: this.canvas, warm: this.awake ? this.sim.warmIds() : [] }
		if (this.roomEditing) {
			const { g } = this
			snapshot.births = {
				nodes: doc.nodes.map(([i]) => g.nodeBirth[i]),
				links: doc.links.map(([a, b]) => g.linkBirth[g.linkBetween(a, b)]),
			}
		}
		return snapshot
	}

	/** Discard undo snapshots and cached document rows after a room projection edits the graph in place. */
	roomChanged() {
		this.#links = undefined
		this.#steps.clear()
		this.seal()
	}

	/**
	 * Undo, redo or revert: back to a recorded state, layout and all. What came back is selected: a delete
	 * undone can be deleted again, or moved, at once; on another canvas, whose ids name other nodes, nothing
	 * is "back", and its view comes back too.
	 */
	private restore(d: Snapshot, branchFrom?: number[]) {
		this.editKey = ""
		const other = d.canvas !== this.canvas
		this.canvas = d.canvas
		const back = other ? [] : (branchFrom ?? d.nodes.map((r) => r[0]).filter((i) => !this.g.alive(i)))
		this.replace(d, !other)
		if (this.roomEditing && d.births) {
			for (let k = 0; k < d.nodes.length; k++) this.g.nodeBirth[d.nodes[k][0]] = d.births.nodes[k]
			for (let k = 0; k < d.links.length; k++) {
				const [a, b] = d.links[k]
				const e = this.g.linkBetween(a, b)
				if (e >= 0) this.g.linkBirth[e] = d.births.links[k]
			}
		}
		if (back.length) {
			this.selNodes.clear()
			for (const i of back) this.selNodes.add(i)
		}
		if (d.warm.length) {
			this.sim.thaw(d.warm) // recorded on its way to rest: what moved then goes on there, nothing else
			this.awake = true
		}
		this.emit()
	}

	undo() {
		if (this.dragging) return
		const current = this.#snapshot()
		const d = this.#steps.undo(current)
		if (!d) return
		// Carry the branch step's original selection through redo without storing selection for other edits.
		if (d.branchFrom && d.canvas === current.canvas) current.branchFrom = d.branchFrom
		this.restore(d, d.branchFrom)
	}

	redo() {
		if (this.dragging) return
		const current = this.#snapshot()
		const d = this.#steps.redo(current)
		if (!d) return
		if (d.branchFrom && d.canvas === current.canvas) current.branchFrom = d.branchFrom
		this.restore(d)
	}

	/**
	 * Frames every node (or `nodes`) in a screen of `w`×`h` px, at most at natural size. What does not fit
	 * at zoom `legible` opens on its busiest node instead, the rest a pan away.
	 */
	showAll(w: number, h: number, nodes?: Iterable<number>, legible = 0) {
		const { g, view } = this
		const [x0, y0, x1, y1] = g.bounds(nodes)
		if (x0 > x1) return
		const [px, py] = [SAFE[0] + 20, SAFE[1] + 32] // with room to spare
		view.x = (x0 + x1) / 2
		view.y = (y0 + y1) / 2
		view.z = clampZoom(Math.min(1, (w - px * 2) / (x1 - x0), (h - py * 2) / (y1 - y0)))
		if (view.z < legible) {
			let hub = -1
			for (let i = 0; i < g.nodeEnd; i++) if (g.alive(i) && (hub < 0 || g.degree[i] > g.degree[hub])) hub = i
			Object.assign(view, { x: g.x[hub], y: g.y[hub], z: legible })
		}
		this.moved()
	}

	/** Places a node and selects it; -1 if the canvas is full (LIMITS: a fuller one could not be loaded). */
	addNode(x: number, y: number) {
		if (this.g.nodeCount >= LIMITS.nodes) return -1
		this.commit()
		const i = this.g.addNode(x, y)
		this.born.set(i, now())
		this.wake([i]) // a linked node it was placed on makes room
		this.select([i])
		this.emit()
		return i
	}

	cycleSpotlight() {
		if (!this.selNodes.size || this.selLinks.size || this.dragging) return
		this.spotlight.cycle()
		this.emit(false, "overlay")
	}

	/** Grows a new idea from all selected ideas, using the last selected idea for placement and colour. */
	branch(): number {
		const { g, selNodes } = this
		if (
			this.dragging ||
			!selNodes.size ||
			this.selLinks.size ||
			g.nodeCount >= LIMITS.nodes ||
			g.linkCount + selNodes.size > LIMITS.links
		)
			return -1
		const sources = [...selNodes]
		for (const s of sources) if (!g.alive(s)) return -1
		const anchor = sources[sources.length - 1]
		const spot = branchSpot(g, anchor)
		if (!spot) return -1
		this.seal()
		const before = this.#snapshot()
		before.branchFrom = sources
		this.#steps.push(before)
		const i = g.addNode(...spot)
		g.inherit(i, anchor)
		for (const s of sources) {
			g.flags[s] |= F.Linked // Branch only inherits towards the new idea, never back into its sources.
			g.addLink(s, i, Link.Group)
		}
		this.born.set(i, now())
		this.follow = [i]
		this.wake([i], false) // Every source is now one hop away; no spatial scan per source.
		selNodes.clear()
		selNodes.add(i)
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
		this.wake([...added, target], false) // what it links makes room for itself: groups nearby stay put
		this.emit()
	}

	/** One blade segment: warm each cut's neighbourhood as it was cut, then notify once. */
	cut(links: number | Iterable<number>) {
		for (const e of typeof links === "number" ? [links] : links) {
			this.tearFx(e)
			this.g.removeLink(e)
			this.selLinks.delete(e)
			if (e === this.hoverLink) this.hoverLink = -1
			this.wake([this.g.a[e], this.g.b[e]])
		}
		this.emit()
	}

	deleteSelection(record = true) {
		if (!this.selNodes.size && !this.selLinks.size) return
		const g = this.g
		if (record) this.commit()
		for (const i of this.selNodes)
			this.fx.push({ k: "poof", x: g.x[i], y: g.y[i], c: g.color[i], t0: now(), d: 380 })
		const around: number[] = [] // surviving neighbours close the gap
		for (const i of this.selNodes) for (const j of g.neighbours(i)) around.push(j)
		for (const e of this.selLinks) {
			around.push(g.a[e], g.b[e])
			g.removeLink(e)
		}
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
		this.emit(true, "overlay")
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
		this.setNodeLabel(i, "title", t)
	}

	setIcon(i: number, icon: string) {
		this.setNodeLabel(i, "icon", icon.length <= LIMITS.icon ? icon : "")
	}

	private setNodeLabel(i: number, field: "title" | "icon", value: string) {
		if (this.g[field][i] === value) return
		this.commit(field === "title" ? `title:${i}` : "")
		const radius = this.g.radius(i)
		this.g[field][i] = value
		const resized = this.g.radius(i) !== radius
		if (resized) this.wake([i])
		this.emit(true, resized ? "geometry" : "overlay")
	}

	setLinkLabel(e: number, text: string) {
		const label = clip(text.trim(), LIMITS.title).trimEnd()
		if (!this.g.linkAlive[e] || label === (this.g.linkLabels.get(e) ?? "")) return
		this.commit(`link-label:${e}`)
		if (label) this.g.linkLabels.set(e, label)
		else this.g.linkLabels.delete(e)
		this.#links = undefined // history rows include labels; physics and line geometry do not
		this.emit(true, "overlay")
	}

	setNote(i: number, note: string) {
		const n = clip(note, LIMITS.note)
		if (this.g.note[i] === n) return
		this.commit(`note:${i}`)
		this.g.note[i] = n
		this.emit(true, "overlay")
	}

	select(nodes: Iterable<number>, links: Iterable<number> = []) {
		this.seal()
		this.selNodes.clear()
		this.selLinks.clear()
		for (const i of nodes) this.selNodes.add(i)
		for (const e of links) this.selLinks.add(e)
		this.emit(false, "selection")
	}

	/** Adds node `i` to the selection, last: a placed node stays in it (the keyboard's Shift+arrows). */
	extend(i: number) {
		this.seal()
		this.selNodes.delete(i)
		this.selNodes.add(i)
		this.emit(false, "overlay")
	}

	toggleNode(i: number) {
		this.seal()
		if (!this.selNodes.delete(i)) this.selNodes.add(i)
		this.emit(false, "overlay")
	}

	toggleLink(e: number) {
		this.seal()
		if (!this.selLinks.delete(e)) this.selLinks.add(e)
		this.emit(false, "selection")
	}

	get empty() {
		return this.g.nodeCount === 0
	}
}

/** Room kept at the screen's sides and at its top and bottom: for the corner buttons and the toolbar. */
export const SAFE = [40, 64] as const
/** Canvases opened so far: each one's number tags its undo steps. */
let canvases = 0

/**
 * An undo step: the canvas as it was, with which canvas it is (ids name the same nodes only within one)
 * and which of its nodes were still moving then.
 */
interface Snapshot extends Doc {
	canvas: number
	warm: number[]
	births?: { nodes: number[]; links: number[] }
	branchFrom?: number[]
}

/** Nearest clear point on either axis through the anchor, preferring right on ties. */
function branchSpot(g: Graph, anchor: number): [number, number] | undefined {
	const limit = LIMITS.coord
	const x = Math.max(-limit, Math.min(limit, g.x[anchor]))
	const y = Math.max(-limit, Math.min(limit, g.y[anchor]))
	let best: [number, number] | undefined
	let distance = Infinity
	for (const horizontal of [true, false]) {
		const [along, across, origin, fixed] = horizontal ? [g.x, g.y, x, y] : [g.y, g.x, y, x]
		// Project padded node circles onto this line, then merge the blocked run around the anchor.
		// Even a packed canvas takes two sorts, not a scan of all nodes for each candidate.
		const blocked: [number, number][] = []
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!g.alive(i)) continue
			const r = g.radius(i) + NODE_SIZE / 2 + 32
			const offset = across[i] - fixed
			if (Math.abs(offset) >= r) continue
			const half = Math.sqrt(r * r - offset * offset)
			blocked.push([along[i] - half, along[i] + half])
		}
		let lo = -Infinity
		let hi = -Infinity
		for (const [a, b] of blocked.sort((p, q) => p[0] - q[0])) {
			if (a > hi) {
				if (hi >= origin || a > origin) break
				lo = a
			}
			hi = Math.max(hi, b)
		}
		if (hi < origin) lo = hi = origin
		for (const p of [hi, lo]) {
			const d = Math.abs(p - origin)
			if (Math.abs(p) > limit || d >= distance) continue
			distance = d
			best = horizontal ? [p, fixed] : [fixed, p]
		}
	}
	return best
}
