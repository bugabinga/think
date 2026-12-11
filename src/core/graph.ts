/**
 * The graph: nodes and links in struct-of-arrays form, so the physics loop touches flat typed arrays only.
 * Slots are recycled through free lists; `alive` marks which slots are in use.
 */

export const Link = { Group: 0, Depends: 1, Loose: 2, Opposes: 3 } as const
export type Link = (typeof Link)[keyof typeof Link]
export const LINK_NAMES = ["Group", "Depends", "Loose", "Opposes"] as const

/** Node flags. */
export const F = {
	Alive: 1,
	/** Colour was chosen by the user: inheritance never overrides it. */
	UserColor: 2,
	/** Has been linked at least once: inheritance already happened. */
	Linked: 4,
	/** Held by the pointer: physics moves it only through the drag. */
	Pinned: 8,
	/** Aimed at by a drag, or just dropped: physics leaves it where it is for now. */
	Held: 16,
} as const

export const NODE_SIZE = 52

const grow = <T extends Float64Array | Float32Array | Int32Array | Uint8Array>(
	Ctor: { new (n: number): T },
	old: T | undefined,
	n: number,
): T => {
	const a = new Ctor(n)
	if (old) a.set(old)
	return a
}

export class Graph {
	/** Node slots in use are below `nodeEnd`. */
	nodeEnd = 0
	x!: Float64Array
	y!: Float64Array
	vx!: Float32Array
	vy!: Float32Array
	color!: Uint8Array
	flags!: Uint8Array
	degree!: Int32Array
	title: string[] = []
	icon: string[] = []
	note: string[] = []

	linkEnd = 0
	readonly linkLabels = new Map<number, string>()
	a!: Int32Array
	b!: Int32Array
	type!: Uint8Array
	linkAlive!: Uint8Array

	/** Birth stamps distinguish different occupants of a recycled slot. Undo can restore a stamp. */
	readonly nodeBirth: number[] = []
	readonly linkBirth: number[] = []
	/** Bumped when entity-to-slot bindings change, not on link field edits or motion. */
	entities = 0
	private protectedTear?: number

	/** Bumped on every structural change (links added, removed, retyped or flipped). */
	topology = 0

	private freeNodes: number[] = []
	private freeLinks: number[] = []
	/** Incident links keyed by neighbour: pair lookup and local walks share the same index. */
	private incident: (Map<number, number> | undefined)[] = []

	linksOf(i: number): Iterable<number> {
		return this.incident[i]?.values() ?? []
	}

	neighbours(i: number): Iterable<number> {
		return this.incident[i]?.keys() ?? []
	}

	constructor() {
		this.growNodes(256)
		this.growLinks(512)
	}

	get nodeCapacity() {
		return this.x.length
	}
	get linkCapacity() {
		return this.a.length
	}

	private growNodes(n: number) {
		this.x = grow(Float64Array, this.x, n)
		this.y = grow(Float64Array, this.y, n)
		this.vx = grow(Float32Array, this.vx, n)
		this.vy = grow(Float32Array, this.vy, n)
		this.color = grow(Uint8Array, this.color, n)
		this.flags = grow(Uint8Array, this.flags, n)
		this.degree = grow(Int32Array, this.degree, n)
	}

	private growLinks(n: number) {
		this.a = grow(Int32Array, this.a, n)
		this.b = grow(Int32Array, this.b, n)
		this.type = grow(Uint8Array, this.type, n)
		this.linkAlive = grow(Uint8Array, this.linkAlive, n)
	}

	alive(i: number) {
		return (this.flags[i] & F.Alive) !== 0
	}

	/** The box around `nodes`, or every live node: [x0, y0, x1, y1], with x0 > x1 when there are none. */
	bounds(nodes?: Iterable<number>): [number, number, number, number] {
		let x0 = Infinity
		let y0 = Infinity
		let x1 = -Infinity
		let y1 = -Infinity
		const add = (i: number) => {
			const r = this.radius(i)
			x0 = Math.min(x0, this.x[i] - r)
			x1 = Math.max(x1, this.x[i] + r)
			y0 = Math.min(y0, this.y[i] - r)
			y1 = Math.max(y1, this.y[i] + r)
		}
		if (nodes) for (const i of nodes) add(i)
		else for (let i = 0; i < this.nodeEnd; i++) if (this.alive(i)) add(i)
		return [x0, y0, x1, y1]
	}

	radius(i: number) {
		// Budget 8 world pixels per character plus inset, without making layout depend on a loaded font.
		const letters = this.icon[i] ? 0 : this.title[i].length
		const contentRadius = Math.max(NODE_SIZE / 2, Math.min(76, 12 + 4 * letters))
		const degree = this.degree[i]
		return contentRadius + (degree <= 1 ? 0 : 4 * Math.log2(Math.min(16, degree)))
	}

	addNode(x: number, y: number, at?: number): number {
		let i: number
		if (at !== undefined) {
			i = at
			if (i >= this.nodeEnd) {
				for (let k = this.nodeEnd; k < i; k++) this.freeNodes.push(k)
				this.nodeEnd = i + 1
			} else {
				const k = this.freeNodes.indexOf(i)
				if (k < 0) throw new Error(`node slot ${i} in use`)
				this.freeNodes.splice(k, 1)
			}
		} else i = this.freeNodes.pop() ?? this.nodeEnd++
		while (i >= this.nodeCapacity) this.growNodes(this.nodeCapacity * 2)
		this.x[i] = x
		this.y[i] = y
		this.vx[i] = this.vy[i] = 0
		this.color[i] = 0
		this.flags[i] = F.Alive
		this.degree[i] = 0
		this.title[i] = this.icon[i] = this.note[i] = ""
		this.nodeBirth[i] = ++this.entities
		return i
	}

	/** Removes nodes and their links, in one pass over the links. */
	removeNodes(nodes: Iterable<number>) {
		const gone = new Set<number>()
		let linked = false
		for (const i of nodes)
			if (this.alive(i)) {
				gone.add(i)
				linked ||= this.degree[i] > 0
			}
		if (linked)
			for (let e = 0; e < this.linkEnd; e++)
				if (this.linkAlive[e] && (gone.has(this.a[e]) || gone.has(this.b[e]))) this.removeLink(e)
		for (const i of gone) {
			this.flags[i] = 0
			this.title[i] = this.icon[i] = this.note[i] = ""
			this.freeNodes.push(i)
		}
		if (gone.size) this.entities++
	}

	linkBetween(a: number, b: number): number {
		return this.incident[a]?.get(b) ?? -1
	}

	/** Adds a link; returns -1 for a self link or when the pair is already linked. */
	addLink(a: number, b: number, type: Link = Link.Group): number {
		if (a === b || this.incident[a]?.has(b) || !this.alive(a) || !this.alive(b)) return -1
		const e = this.freeLinks.pop() ?? this.linkEnd++
		while (e >= this.linkCapacity) this.growLinks(this.linkCapacity * 2)
		this.a[e] = a
		this.b[e] = b
		this.type[e] = type
		this.linkAlive[e] = 1
		this.linkBirth[e] = ++this.entities
		this.incident[a] ??= new Map()
		this.incident[b] ??= new Map()
		this.incident[a].set(b, e)
		this.incident[b].set(a, e)
		this.degree[a]++
		this.degree[b]++
		this.topology++
		return e
	}

	/** Called by App's tear callback, which runs immediately before the simulation removes the link. */
	protectTear(e: number) {
		this.protectedTear = e
	}

	removeLink(e: number, keepMotion = false) {
		if (this.protectedTear === e) {
			this.protectedTear = undefined
			return
		}
		if (!this.linkAlive[e]) return
		this.linkAlive[e] = 0
		this.linkLabels.delete(e)
		this.incident[this.a[e]]?.delete(this.b[e])
		this.incident[this.b[e]]?.delete(this.a[e])
		for (const i of [this.a[e], this.b[e]])
			if (--this.degree[i] === 0 && !keepMotion) this.vx[i] = this.vy[i] = 0
		this.freeLinks.push(e)
		this.entities++
		this.topology++
	}

	setType(e: number, t: Link) {
		if (this.type[e] === t) return
		this.type[e] = t
		this.topology++
	}

	flip(e: number) {
		const a = this.a[e]
		this.a[e] = this.b[e]
		this.b[e] = a
		this.topology++
	}

	clear() {
		this.flags.fill(0)
		this.linkAlive.fill(0)
		this.linkLabels.clear()
		this.degree.fill(0)
		this.incident = []
		this.freeNodes = []
		this.freeLinks = []
		this.nodeEnd = this.linkEnd = 0
		this.nodeBirth.length = this.linkBirth.length = 0
		this.protectedTear = undefined
		this.entities++
		this.title = []
		this.icon = []
		this.note = []
		this.topology++
	}

	get nodeCount() {
		return this.nodeEnd - this.freeNodes.length
	}
	get linkCount() {
		return this.linkEnd - this.freeLinks.length
	}

	/** One-time inheritance on a node's first link: an unlinked node without a user colour takes its partner's. */
	inherit(a: number, b: number) {
		const fa = !(this.flags[a] & (F.Linked | F.UserColor))
		const fb = !(this.flags[b] & (F.Linked | F.UserColor))
		if (fa && this.color[b]) this.color[a] = this.color[b]
		else if (fb && this.color[a]) this.color[b] = this.color[a]
		this.flags[a] |= F.Linked
		this.flags[b] |= F.Linked
	}
}
