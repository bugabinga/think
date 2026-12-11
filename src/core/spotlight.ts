import type { Graph } from "./graph"

export type SpotlightDepth = 0 | 1 | 2
export type SpotlightMembership = { nodes: ReadonlySet<number>; links: ReadonlySet<number> }

/** Transient focus around selected nodes. All relation types are walked in both directions. */
export class Spotlight {
	depth: SpotlightDepth = 0
	private cached?: SpotlightMembership
	private cachedDepth: SpotlightDepth = 0
	private topology = -1
	private seeds = new Set<number>()

	constructor(private g: Graph) {}

	cycle() {
		if (this.depth === 2) this.clear()
		else this.depth = this.depth === 0 ? 1 : 2
	}

	clear() {
		this.depth = 0
		this.selectionChanged()
	}

	selectionChanged() {
		this.cached = undefined
		this.seeds.clear()
	}

	/** The induced subgraph at the current depth, or no focus. */
	membership(selected: ReadonlySet<number>): SpotlightMembership | undefined {
		const { g, depth, cached, seeds } = this
		if (!depth || !selected.size) return undefined
		if (
			cached &&
			this.cachedDepth === depth &&
			this.topology === g.topology &&
			selected.size === seeds.size
		) {
			let same = true
			for (const i of selected)
				if (!seeds.has(i) || cached.nodes.has(i) !== g.alive(i)) {
					same = false
					break
				}
			if (same) return cached.nodes.size ? cached : undefined
		}

		seeds.clear()
		const nodes = new Set<number>()
		for (const i of selected) {
			seeds.add(i)
			if (g.alive(i)) nodes.add(i)
		}
		const frontier = [...nodes]
		let start = 0
		for (let hop = 0; hop < depth; hop++) {
			const end = frontier.length
			for (; start < end; start++)
				for (const i of g.neighbours(frontier[start])) {
					if (nodes.has(i)) continue
					nodes.add(i)
					frontier.push(i)
				}
		}
		const links = new Set<number>()
		for (const i of nodes) for (const e of g.linksOf(i)) if (g.a[e] === i && nodes.has(g.b[e])) links.add(e)
		this.topology = g.topology
		this.cachedDepth = depth
		this.cached = { nodes, links }
		return nodes.size ? this.cached : undefined
	}
}
