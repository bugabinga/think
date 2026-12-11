import { F, type Graph, LINK_NAMES, type Link } from "./graph"

/**
 * The serialised canvas, used for undo history, local persistence and share links.
 * Compact tuples keep share links short. Version 1.
 */
export interface Doc {
	v: 1
	nodes: NodeRec[]
	links: LinkRec[]
	view?: View
}
/** id, x, y, colour, flags (user colour / linked), title, icon, note. Trailing empty strings are omitted. */
export type NodeRec = [number, number, number, number, number, string?, string?, string?]
/** source, target, type, optional label */
export type LinkRec = [number, number, Link, string?]
export interface View {
	x: number
	y: number
	z: number
}
/** Zoom range of the view. */
export const clampZoom = (z: number) => Math.min(4, Math.max(0.08, z))

export const LIMITS = {
	nodes: 10_000, // what the simulation and renderer keep fluid; App never makes more
	links: 40_000,
	title: 200,
	icon: 80,
	note: 100_000,
	colors: 8, // the palette's size
	coord: 1e7,
}
const KEPT_FLAGS = F.UserColor | F.Linked

const round = (v: number) => Math.round(v * 10) / 10

/** Fresh document rows unless history supplies its own link rows for this exact topology. */
export function toDoc(g: Graph, view?: View, links?: LinkRec[]): Doc {
	const nodes: NodeRec[] = []
	for (let i = 0; i < g.nodeEnd; i++) {
		if (!g.alive(i)) continue
		const r: NodeRec = [i, round(g.x[i]), round(g.y[i]), g.color[i], g.flags[i] & KEPT_FLAGS]
		if (g.title[i] || g.icon[i] || g.note[i]) r[5] = g.title[i]
		if (g.icon[i] || g.note[i]) r[6] = g.icon[i]
		if (g.note[i]) r[7] = g.note[i]
		nodes.push(r)
	}
	if (!links) {
		links = []
		for (let e = 0; e < g.linkEnd; e++) {
			if (!g.linkAlive[e]) continue
			const row: LinkRec = [g.a[e], g.b[e], g.type[e] as Link]
			const label = g.linkLabels.get(e)
			if (label) row[3] = label
			links.push(row)
		}
	}
	return view ? { v: 1, nodes, links, view: { ...view } } : { v: 1, nodes, links }
}

/** Replaces the graph's contents with the document's. Node ids are kept, so undo preserves identity. */
export function load(g: Graph, doc: Doc) {
	g.clear()
	// ascending ids: every slot is new or a gap left behind, so placing a node is O(1)
	const nodes = doc.nodes.toSorted((p, q) => p[0] - q[0])
	for (const [id, x, y, color, flags, title, icon, note] of nodes) {
		g.addNode(x, y, id)
		g.color[id] = color
		g.flags[id] |= flags & KEPT_FLAGS
		g.title[id] = title ?? ""
		g.icon[id] = icon ?? ""
		g.note[id] = note ?? ""
	}
	for (const [a, b, t, label] of doc.links) {
		const e = g.addLink(a, b, t)
		if (e >= 0 && label) g.linkLabels.set(e, label)
	}
}

const isInt = (v: unknown, lo: number, hi: number): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= lo && v < hi
const isNum = (v: unknown, lim: number): v is number =>
	typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= lim
const isStr = (v: unknown, max: number) => v === undefined || (typeof v === "string" && v.length <= max)

/** Validates untrusted input (storage, share links). Returns null unless it is a well-formed Doc. */
export function parseDoc(input: unknown): Doc | null {
	if (!input || typeof input !== "object") return null
	const d = input as Record<string, unknown>
	if (d.v !== 1 || !Array.isArray(d.nodes) || !Array.isArray(d.links)) return null
	if (d.nodes.length > LIMITS.nodes || d.links.length > LIMITS.links) return null
	const ids = new Set<number>()
	let top = -1
	for (const r of d.nodes as unknown[]) {
		if (!Array.isArray(r) || r.length < 5 || r.length > 8) return null
		const [id, x, y, c, f, title, icon, note] = r
		if (!isInt(id, 0, LIMITS.nodes * 4) || ids.has(id)) return null
		if (!isNum(x, LIMITS.coord) || !isNum(y, LIMITS.coord)) return null
		if (!isInt(c, 0, LIMITS.colors) || !isInt(f, 0, 256)) return null
		if (!isStr(title, LIMITS.title) || !isStr(icon, LIMITS.icon) || !isStr(note, LIMITS.note)) return null
		ids.add(id)
		top = Math.max(top, id)
	}
	for (const r of d.links as unknown[]) {
		if (!Array.isArray(r) || r.length < 3 || r.length > 4 || !isStr(r[3], LIMITS.title)) return null
		const [a, b, t] = r
		if (!ids.has(a) || !ids.has(b) || a === b || !isInt(t, 0, LINK_NAMES.length)) return null
	}
	if (d.view !== undefined) {
		const v = d.view as Record<string, unknown>
		if (
			!v ||
			!isNum(v.x, LIMITS.coord) ||
			!isNum(v.y, LIMITS.coord) ||
			!isNum(v.z, 100) ||
			(v.z as number) <= 0
		)
			return null
	}
	// rebuild rather than pass through: nothing unknown rides along into storage, flags this app does not
	// keep included, nor a second link between one pair
	const pairs = new Set<string>()
	const doc: Doc = {
		v: 1,
		nodes: (d.nodes as NodeRec[]).map(([id, x, y, c, f, ...text]) => [id, x, y, c, f & KEPT_FLAGS, ...text]),
		links: (d.links as LinkRec[]).filter(([a, b]) => {
			const k = a < b ? `${a} ${b}` : `${b} ${a}`
			return !pairs.has(k) && !!pairs.add(k)
		}),
	}
	// Deleting most of a full canvas can leave even a single live native slot near LIMITS.nodes.
	// Keep every native id. Fit larger imported ids into unused slots to bound all graph scans.
	if (top >= LIMITS.nodes) {
		const to = new Map<number, number>()
		let free = 0
		for (const row of doc.nodes) {
			if (row[0] < LIMITS.nodes) continue
			while (ids.has(free)) free++
			to.set(row[0], free)
			row[0] = free++
		}
		doc.links = doc.links.map(([a, b, t, ...label]) => [to.get(a) ?? a, to.get(b) ?? b, t, ...label])
	}
	if (d.view) {
		const { x, y, z } = d.view as View
		doc.view = { x, y, z: clampZoom(z) }
	}
	return doc
}
