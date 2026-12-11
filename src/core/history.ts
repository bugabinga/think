import type { Doc, LinkRec, NodeRec } from "./doc"

/** Changed tuples are literals; unchanged runs refer to the adjacent snapshot. */
type Rows<T> = (T | { from: number; count: number })[]

function same(a: readonly unknown[], b: readonly unknown[]) {
	if (a.length !== b.length) return false
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
	return true
}

function encode<T extends NodeRec | LinkRec>(rows: T[], source: T[]): Rows<T> {
	if (rows === source) return rows.length ? [{ from: 0, count: rows.length }] : []
	// Match the suffix from the end too: inserting or deleting one row need not retain the rest.
	let tail = rows.length
	const shift = source.length - rows.length
	while (tail > 0 && tail + shift > 0 && same(rows[tail - 1], source[tail + shift - 1])) tail--
	const parts: Rows<T> = []
	for (let i = 0; i < tail; ) {
		const from = i
		while (i < tail && i < source.length && same(rows[i], source[i])) i++
		if (from < i) parts.push({ from, count: i - from })
		else parts.push(rows[i++])
	}
	if (tail < rows.length) parts.push({ from: tail + shift, count: rows.length - tail })
	return parts
}

function decode<T extends NodeRec | LinkRec>(parts: Rows<T>, source: T[]): T[] {
	const rows: T[] = []
	for (const part of parts) {
		if (Array.isArray(part)) rows.push(part)
		else for (let i = part.from; i < part.from + part.count; i++) rows.push(source[i])
	}
	return rows
}

/** Keep one complete head. Older entries retain metadata, changed rows and run descriptors only. */
class Stack<D extends Doc> {
	private head?: D
	private older: (D | { meta: Omit<D, "nodes" | "links">; nodes: Rows<NodeRec>; links: Rows<LinkRec> })[] = []

	push(doc: D) {
		if (this.head) {
			const { nodes, links, ...meta } = this.head
			this.older.push({ meta, nodes: encode(nodes, doc.nodes), links: encode(links, doc.links) })
		}
		this.head = doc
	}

	base(doc: D) {
		if (this.head) this.older.unshift(doc)
		else this.head = doc
	}

	pop() {
		const doc = this.head
		if (!doc) return
		const prev = this.older.pop()
		this.head =
			prev &&
			("v" in prev
				? prev
				: ({
						...prev.meta,
						nodes: decode(prev.nodes, doc.nodes),
						links: decode(prev.links, doc.links),
					} as D))
		return doc
	}

	get depth() {
		return this.older.length + Number(!!this.head)
	}
}

export class History<D extends Doc = Doc> {
	private past = new Stack<D>()
	private future = new Stack<D>()
	private displaced?: Stack<D> // a cancelled push must restore the redo branch it displaced
	/** Steps ever recorded: tells whether an edit recorded one. */
	pushes = 0

	/** UI may inspect or clear history, but does not own the recorded tuples. */
	status() {
		const stack = this
		return {
			get pushes() {
				return stack.pushes
			},
			get depth() {
				return stack.depth
			},
			get canUndo() {
				return stack.canUndo
			},
			get canRedo() {
				return stack.canRedo
			},
			clear: () => stack.clear(),
		}
	}

	push(before: D) {
		this.pushes++
		this.past.push(before)
		this.displaced = this.canRedo ? this.future : undefined
		if (this.displaced) this.future = new Stack<D>()
	}

	base(doc: D) {
		this.past.base(doc)
	}

	undo(current: D): D | undefined {
		this.displaced = undefined
		const d = this.past.pop()
		if (d) this.future.push(current)
		return d
	}

	redo(current: D): D | undefined {
		const d = this.future.pop()
		if (d) this.past.push(current)
		return d
	}

	/** Takes back the last recorded state without making it redoable: for a cancelled gesture. */
	drop(): D | undefined {
		if (this.displaced) this.future = this.displaced
		this.displaced = undefined
		return this.past.pop()
	}

	clear() {
		this.displaced = undefined
		this.past = new Stack<D>()
		this.future = new Stack<D>()
	}

	get depth() {
		return this.past.depth
	}
	get canUndo() {
		return this.depth > 0
	}
	get canRedo() {
		return this.future.depth > 0
	}
}
