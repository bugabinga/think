import type { App } from "./app"
import { LIMITS, parseDoc } from "./core/doc"
import { F, type Link } from "./core/graph"

export type ID = string
export type NodeData = { title: string; icon: string; note: string; color: number; flags: number }
export type LinkData = { a: ID; b: ID; type: number; label: string }
export type RoomState = { rev: number; nodes: Record<ID, NodeData>; links: Record<ID, LinkData> }
export type Op =
	| { kind: "node.add"; id: ID; value: NodeData; near?: ID }
	| { kind: "link.add"; id: ID; value: LinkData }
	| { kind: "node.set" | "link.set"; id: ID; field: string; value: string | number }
	| { kind: "node.del" | "link.del"; id: ID }

const ID_PATTERN = /^[0-9a-f]{32}$/
export const ROOM_FLAGS = F.UserColor | F.Linked
export const roomId = (): ID =>
	Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")

const nodeFields = ["title", "icon", "note", "color", "flags"] as const
const linkFields = ["type", "label"] as const

/** Replay the queue without mutating canonical data, including the server's unordered-pair rule. */
function overlay(
	state: RoomState,
	pending: readonly Op[],
	retiredNodes: ReadonlySet<ID>,
	retiredLinks: ReadonlySet<ID>,
) {
	const near = new Map<ID, ID>()
	if (!pending.length) return { ...state, near }
	const nodes = { ...state.nodes }
	const links = { ...state.links }
	const incident = new Map<ID, Map<ID, ID>>()
	const deadNodes = new Set(retiredNodes)
	const deadLinks = new Set(retiredLinks)
	const index = (id: ID, { a, b }: LinkData) => {
		for (const [from, to] of [
			[a, b],
			[b, a],
		]) {
			let edges = incident.get(from)
			if (!edges) {
				edges = new Map()
				incident.set(from, edges)
			}
			edges.set(to, id)
		}
	}
	const unlink = (id: ID) => {
		const link = links[id]
		if (!link) return
		incident.get(link.a)?.delete(link.b)
		incident.get(link.b)?.delete(link.a)
		deadLinks.add(id)
		delete links[id]
	}
	for (const id in links) index(id, links[id])
	for (const op of pending) {
		const { id } = op
		switch (op.kind) {
			case "node.add":
				if (nodes[id] || deadNodes.has(id)) break
				nodes[id] = op.value
				if (op.near) near.set(id, op.near)
				break
			case "node.del":
				if (!nodes[id]) break
				deadNodes.add(id)
				for (const e of incident.get(id)?.values() ?? []) unlink(e)
				delete nodes[id]
				break
			case "link.add": {
				const { a, b } = op.value
				if (links[id] || deadLinks.has(id)) break
				if (!nodes[a] || !nodes[b] || a === b || incident.get(a)?.has(b)) {
					deadLinks.add(id)
					break
				}
				links[id] = op.value
				index(id, op.value)
				break
			}
			case "link.del":
				unlink(id)
				break
			case "node.set": {
				const { field, value } = op
				if (!nodes[id]) break
				if ((field === "title" || field === "icon" || field === "note") && typeof value === "string")
					nodes[id] = { ...nodes[id], [field]: value }
				else if (field === "color" && typeof value === "number") nodes[id] = { ...nodes[id], color: value }
				else if (field === "flags" && typeof value === "number")
					nodes[id] = { ...nodes[id], flags: value & ROOM_FLAGS }
				break
			}
			case "link.set": {
				const link = links[id]
				if (!link) break
				const { field, value } = op
				if (field === "source" && value === link.b) links[id] = { ...link, a: link.b, b: link.a }
				else if (field === "type" && typeof value === "number") links[id] = { ...link, type: value }
				else if (field === "label" && typeof value === "string") links[id] = { ...link, label: value }
				break
			}
		}
	}
	return { rev: state.rev, nodes, links, near }
}

class Ids {
	byBirth = new Map<number, ID>()
	slots = new Map<ID, number>()

	bind(birth: number, slot: number, id = roomId()) {
		this.byBirth.set(birth, id)
		this.slots.set(id, slot)
		return id
	}
}

// Candidate centers on a world lattice: sample the existing canvas anew, not a per-poll spawn counter.
const SPACING = 192 // room for two maximum node radii with padding
const GRID_EDGE = Math.floor(LIMITS.coord / SPACING)
const gridKey = (x: number, y: number) => x * (2 * GRID_EDGE + 1) + y
const gridCoord = (p: number) => Math.max(-GRID_EDGE, Math.min(GRID_EDGE, Math.round(p / SPACING)))

class PlacementGrid {
	private blocked = new Set<number>()

	get used() {
		return this.blocked.size
	}

	occupy(x: number, y: number) {
		const sx = gridCoord(x)
		const sy = gridCoord(y)
		for (let i = sx - 1; i <= sx + 1; i++)
			for (let j = sy - 1; j <= sy + 1; j++)
				if (
					Math.abs(i) <= GRID_EDGE &&
					Math.abs(j) <= GRID_EDGE &&
					(x - i * SPACING) ** 2 + (y - j * SPACING) ** 2 < SPACING ** 2
				)
					this.blocked.add(gridKey(i, j))
	}

	*around(x: number, y: number, rings: number): Generator<[number, number], void> {
		const sx = gridCoord(x)
		const sy = gridCoord(y)
		if (!this.blocked.has(gridKey(sx, sy))) yield [sx * SPACING, sy * SPACING]
		for (let r = 1; r <= rings; r++) {
			for (let k = 0; k < r * 2; k++) {
				const d = k % 2 ? (k + 1) / 2 : -k / 2
				for (const [i, j] of [
					[sx + r, sy + d],
					[sx - d, sy + r],
					[sx - r, sy - d],
					[sx + d, sy - r],
				]) {
					if (Math.abs(i) <= GRID_EDGE && Math.abs(j) <= GRID_EDGE && !this.blocked.has(gridKey(i, j)))
						yield [i * SPACING, j * SPACING]
				}
			}
		}
	}
}

/** App graph ⇄ semantic room graph. Network state and the durable edit queue belong to the caller. */
export class RoomModel {
	#nodes = new Ids()
	#links = new Ids()
	#indexedAt = -1
	#baselineAt = -1
	#baseline?: RoomState
	#canonical?: RoomState
	#shownPending?: readonly Op[]
	#retiredNodes = new Set<ID>()
	#retiredLinks = new Set<ID>()

	constructor(private readonly app: App) {}

	/** The only path that exports a private canvas as a room's initial contents. */
	seed(): RoomState {
		const state = this.#read()
		if (!this.#baseline) {
			this.#baseline = state
			this.#baselineAt = this.#indexedAt
			this.#canonical = state
		}
		return state
	}

	/** Call after a gesture ends too: blade release itself need not notify App listeners. */
	capture(): Op[] {
		const before = this.#baseline
		if (!before || this.app.dragging) return []
		const { g } = this.app
		const next = this.#read()
		if (next === before) return []
		const ops: Op[] = []
		for (const id in before.links) {
			const { a, b } = before.links[id]
			if (!next.links[id] && next.nodes[a] && next.nodes[b]) ops.push({ kind: "link.del", id })
		}
		for (const id in before.nodes) if (!next.nodes[id]) ops.push({ kind: "node.del", id })
		for (const id in next.nodes) {
			const value = next.nodes[id]
			const prev = before.nodes[id]
			if (prev === value) continue
			if (!prev) {
				const i = this.#nodes.slots.get(id) as number
				let near: ID | undefined
				for (const j of g.neighbours(i)) {
					const neighbour = this.#nodes.byBirth.get(g.nodeBirth[j])
					if (neighbour && before.nodes[neighbour]) {
						near = neighbour
						break
					}
				}
				ops.push(near ? { kind: "node.add", id, value, near } : { kind: "node.add", id, value })
			} else {
				for (const field of nodeFields)
					if (prev[field] !== value[field]) ops.push({ kind: "node.set", id, field, value: value[field] })
			}
		}
		for (const id in next.links) {
			const value = next.links[id]
			const prev = before.links[id]
			if (prev === value) continue
			if (!prev) ops.push({ kind: "link.add", id, value })
			else {
				if (prev.a !== value.a) ops.push({ kind: "link.set", id, field: "source", value: value.a })
				for (const field of linkFields)
					if (prev[field] !== value[field]) ops.push({ kind: "link.set", id, field, value: value[field] })
			}
		}
		this.#baseline = next
		this.#baselineAt = this.#indexedAt
		if (ops.length) this.#shownPending = undefined
		return ops
	}

	/** Caller captures before applying and defers projection until any active gesture finishes. */
	apply(state: RoomState, pending: readonly Op[]): void {
		if (this.app.dragging) return
		const before = this.#read()
		if (
			before === this.#baseline &&
			this.#canonical?.rev === state.rev &&
			this.#shownPending?.length === pending.length &&
			pending.every((op, i) => op === this.#shownPending?.[i])
		)
			return
		// Remember canonical deletions only while the matching add is pending a retry.
		const retiredNodes = new Set<ID>()
		const retiredLinks = new Set<ID>()
		for (const { kind, id } of pending) {
			if (
				kind === "node.add" &&
				!state.nodes[id] &&
				(this.#canonical?.nodes[id] || this.#retiredNodes.has(id))
			)
				retiredNodes.add(id)
			if (
				kind === "link.add" &&
				!state.links[id] &&
				(this.#canonical?.links[id] || this.#retiredLinks.has(id))
			)
				retiredLinks.add(id)
		}
		this.#retiredNodes = retiredNodes
		this.#retiredLinks = retiredLinks
		const target = overlay(state, pending, retiredNodes, retiredLinks)
		const { app } = this
		const { g } = app
		let geometry = false
		let changed = false

		for (const [id, e] of this.#links.slots) {
			if (target.links[id]) continue
			this.#links.slots.delete(id)
			this.#links.byBirth.delete(g.linkBirth[e])
			g.removeLink(e, true)
			app.selLinks.delete(e)
			if (app.hoverLink === e) app.hoverLink = -1
			geometry = true
		}
		const gone = new Set<number>()
		for (const [id, i] of this.#nodes.slots) {
			if (target.nodes[id]) continue
			this.#nodes.slots.delete(id)
			this.#nodes.byBirth.delete(g.nodeBirth[i])
			gone.add(i)
			app.selNodes.delete(i)
			app.born.delete(i)
			if (app.hoverNode === i) app.hoverNode = -1
			if (app.candidate === i) app.candidate = -1
		}
		if (gone.size) {
			g.removeNodes(gone)
			app.follow = app.follow.filter((i) => !gone.has(i))
			app.ghost = app.ghost.filter((i) => !gone.has(i))
			geometry = true
		}

		geometry = this.#place(target) || geometry
		const settle = new Set<number>()
		for (const [id, i] of this.#nodes.slots) {
			const value = target.nodes[id]
			const prev = before.nodes[id]
			if (prev && nodeFields.every((f) => prev[f] === value[f])) continue
			const radius = g.radius(i)
			g.title[i] = value.title
			g.icon[i] = value.icon
			g.note[i] = value.note
			g.color[i] = value.color
			g.flags[i] = (g.flags[i] & ~ROOM_FLAGS) | (value.flags & ROOM_FLAGS)
			geometry ||= radius !== g.radius(i)
			changed = true
		}
		for (const id in target.links) {
			const { a, b, type, label } = target.links[id]
			const src = this.#nodes.slots.get(a) as number
			const dst = this.#nodes.slots.get(b) as number
			let e = this.#links.slots.get(id)
			if (e === undefined) {
				e = g.addLink(src, dst, type as Link)
				if (e < 0) continue
				this.#links.bind(g.linkBirth[e], e, id)
				settle.add(src)
				settle.add(dst)
				geometry = true
			} else {
				if (g.a[e] !== src) {
					g.flip(e)
					geometry = true
				}
				if (g.type[e] !== type) {
					g.setType(e, type as Link)
					geometry = true
				}
			}
			if ((g.linkLabels.get(e) ?? "") !== label) {
				if (label) g.linkLabels.set(e, label)
				else g.linkLabels.delete(e)
				changed = true
			}
		}
		this.#indexedAt = g.entities
		this.#baselineAt = this.#indexedAt
		this.#baseline = { rev: target.rev, nodes: target.nodes, links: target.links }
		// Pending fields can hide a remote edit. Clear history if canonical diverges from both
		// the last canonical value and the local version, even if the overlay didn't change.
		const hidden =
			pending.length > 0 && (!this.#canonical || this.#hasRemoteChange(state, this.#canonical, before))
		this.#canonical = state
		this.#shownPending = pending.slice()
		const staleHistory = !app.roomEditing && (app.history.canUndo || app.history.canRedo)
		app.roomEditing = true
		if (geometry || changed || hidden || staleHistory) {
			app.roomChanged()
			if (settle.size) {
				app.sim.thaw([...settle])
				app.awake = true
			}
			app.emit(false, geometry ? "geometry" : "overlay")
		}
	}

	/** Includes the optimistic canvas, not transport metadata. Persist it alongside the same pending queue. */
	local(): unknown {
		const previous = this.app.dragging ? ([this.#nodes, this.#links, this.#indexedAt] as const) : undefined
		this.#read()
		const doc = this.app.doc()
		const { g } = this.app
		for (const row of doc.nodes) {
			row[1] = g.x[row[0]]
			row[2] = g.y[row[0]]
		}
		const layout = {
			v: 1,
			doc,
			nodes: doc.nodes.map(([i]) => this.#nodes.byBirth.get(g.nodeBirth[i])),
			links: doc.links.map(([a, b]) => this.#links.byBirth.get(g.linkBirth[g.linkBetween(a, b)])),
		}
		// Provisional blade cuts must not drop bindings if Escape restores the gesture snapshot.
		if (previous) [this.#nodes, this.#links, this.#indexedAt] = previous
		return layout
	}

	restoreLocal(value: unknown): void {
		if (!value || typeof value !== "object") return
		const { v, doc: raw, nodes, links } = value as Record<string, unknown>
		if (v !== 1) return
		const doc = parseDoc(raw)
		const validIds = (ids: unknown, length: number): ids is ID[] =>
			Array.isArray(ids) &&
			ids.length === length &&
			new Set(ids).size === length &&
			ids.every((id) => typeof id === "string" && ID_PATTERN.test(id))
		if (!doc || !validIds(nodes, doc.nodes.length) || !validIds(links, doc.links.length)) return
		const { app } = this
		const { g } = app
		app.replace(doc)
		app.awake = false
		this.#nodes = new Ids()
		this.#links = new Ids()
		for (let k = 0; k < doc.nodes.length; k++) {
			const [i] = doc.nodes[k]
			this.#nodes.bind(g.nodeBirth[i], i, nodes[k])
		}
		for (let k = 0; k < doc.links.length; k++) {
			const [a, b] = doc.links[k]
			const e = g.linkBetween(a, b)
			this.#links.bind(g.linkBirth[e], e, links[k])
		}
		this.#indexedAt = g.entities
		this.#baseline = undefined
		this.#canonical = undefined
		this.#shownPending = undefined
		this.#retiredNodes.clear()
		this.#retiredLinks.clear()
		this.#baseline = this.#read()
		this.#baselineAt = this.#indexedAt
		app.roomEditing = true
		app.roomChanged()
		app.emit(false)
	}

	/** When returning to a private canvas, stop tracking identities in App history. */
	dispose() {
		this.app.roomEditing = false
		this.#baseline = undefined
		this.#canonical = undefined
		this.#shownPending = undefined
		this.#retiredNodes.clear()
		this.#retiredLinks.clear()
		this.#indexedAt = this.#baselineAt = -1
		this.#nodes = new Ids()
		this.#links = new Ids()
	}

	#read(): RoomState {
		const { g } = this.app
		const prev = this.#baseline
		const reindex = this.#indexedAt !== g.entities
		const rebuild = this.#baselineAt !== g.entities
		let nodes: RoomState["nodes"] = (!rebuild && prev?.nodes) || {}
		let links: RoomState["links"] = (!rebuild && prev?.links) || {}
		const nodeIds = reindex ? new Ids() : this.#nodes
		const linkIds = reindex ? new Ids() : this.#links
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!g.alive(i)) continue
			const birth = g.nodeBirth[i]
			const known = this.#nodes.byBirth.get(birth)
			const id = reindex ? nodeIds.bind(birth, i, known) : (known as ID)
			const title = g.title[i]
			const icon = g.icon[i]
			const note = g.note[i]
			const color = g.color[i]
			const flags = g.flags[i] & ROOM_FLAGS
			const old = prev?.nodes[id]
			if (
				old?.title === title &&
				old.icon === icon &&
				old.note === note &&
				old.color === color &&
				old.flags === flags
			) {
				if (rebuild) nodes[id] = old
			} else {
				if (nodes === prev?.nodes) nodes = { ...nodes }
				nodes[id] = { title, icon, note, color, flags }
			}
		}
		for (let e = 0; e < g.linkEnd; e++) {
			if (!g.linkAlive[e]) continue
			const birth = g.linkBirth[e]
			const known = this.#links.byBirth.get(birth)
			const id = reindex ? linkIds.bind(birth, e, known) : (known as ID)
			const a = nodeIds.byBirth.get(g.nodeBirth[g.a[e]]) as ID
			const b = nodeIds.byBirth.get(g.nodeBirth[g.b[e]]) as ID
			const type = g.type[e]
			const label = g.linkLabels.get(e) ?? ""
			const old = prev?.links[id]
			if (old?.a === a && old.b === b && old.type === type && old.label === label) {
				if (rebuild) links[id] = old
			} else {
				if (links === prev?.links) links = { ...links }
				links[id] = { a, b, type, label }
			}
		}
		this.#nodes = nodeIds
		this.#links = linkIds
		this.#indexedAt = g.entities
		return prev && nodes === prev.nodes && links === prev.links ? prev : { rev: prev?.rev ?? 0, nodes, links }
	}

	#hasRemoteChange(state: RoomState, prev: RoomState, local: RoomState) {
		if (state.rev === prev.rev) return false
		const differs = <T>(
			next: Record<ID, T>,
			old: Record<ID, T>,
			shown: Record<ID, T>,
			fields: readonly (keyof T)[],
		) => {
			for (const id in next) {
				const data = next[id]
				for (const f of fields) if (data[f] !== old[id]?.[f] && data[f] !== shown[id]?.[f]) return true
			}
			for (const id in old) if (!next[id] && shown[id]) return true
			return false
		}
		return (
			differs(state.nodes, prev.nodes, local.nodes, nodeFields) ||
			differs(state.links, prev.links, local.links, ["a", "b", ...linkFields])
		)
	}

	#place({ nodes, links, near }: ReturnType<typeof overlay>) {
		const { g, view } = this.app
		const slots = this.#nodes.slots
		const missing = new Set<ID>()
		for (const id in nodes) if (!slots.has(id)) missing.add(id)
		if (!missing.size) return false
		const adjacent = new Map<ID, ID[]>()
		const connect = (a: ID, b: ID) => {
			if (!missing.has(a)) return
			const neighbours = adjacent.get(a)
			if (neighbours) neighbours.push(b)
			else adjacent.set(a, [b])
		}
		for (const { a, b } of Object.values(links)) {
			connect(a, b)
			connect(b, a)
		}
		const grid = new PlacementGrid()
		for (const i of slots.values()) grid.occupy(g.x[i], g.y[i])
		// Even at a corner, r rings contain at least (r+1)² valid cells. A placed node takes one.
		const islands = grid.around(view.x, view.y, Math.ceil(Math.sqrt(grid.used + missing.size)))
		const queue: ID[] = []
		const place = (id: ID, anchor?: number) => {
			const near = anchor === undefined ? undefined : grid.around(g.x[anchor], g.y[anchor], 3).next().value
			// The island scan advances once per candidate, rather than revisiting a full centre for each idea.
			const [x, y] = near ?? (islands.next().value as [number, number])
			grid.occupy(x, y)
			const slot = g.addNode(x, y)
			this.#nodes.bind(g.nodeBirth[slot], slot, id)
			missing.delete(id)
			queue.push(id)
		}
		for (const id of missing) {
			const hint = near.get(id)
			const anchor =
				(hint && slots.has(hint) ? hint : undefined) ?? adjacent.get(id)?.find((b) => slots.has(b))
			if (anchor !== undefined) place(id, slots.get(anchor))
		}
		let head = 0
		while (missing.size) {
			if (head === queue.length) place(missing.values().next().value as ID)
			const id = queue[head++]
			// Each new node stores its own neighbours. Queue traversal extends from any placed node.
			for (const other of adjacent.get(id) ?? []) if (missing.has(other)) place(other, slots.get(id))
		}
		return true
	}
}
