import type { Doc } from "./doc"

/** Undo steps kept, and nodes across all of them (memory, on big canvases); older steps are forgotten. */
const DEPTH = 500
const NODES = 250_000

/** Undo/redo over whole-document snapshots. Strings are shared between snapshots, so they are cheap. */
export class History<D extends Doc = Doc> {
	private past: D[] = []
	private future: D[] = []
	private nodes = 0
	/** Steps ever recorded: tells whether an edit recorded one, however full the history is. */
	pushes = 0

	/** Records the state before a change. */
	push(before: D) {
		this.pushes++
		this.nodes += before.nodes.length
		this.past.push(before)
		while (this.past.length > 1 && (this.past.length > DEPTH || this.nodes > NODES))
			this.nodes -= (this.past.shift() as D).nodes.length
		this.future.length = 0
	}

	/** Records a state before every other: the oldest undo step. */
	base(doc: D) {
		this.nodes += doc.nodes.length
		this.past.unshift(doc)
	}

	undo(current: D): D | undefined {
		const d = this.drop()
		if (d) this.future.push(current)
		return d
	}

	redo(current: D): D | undefined {
		const d = this.future.pop()
		if (d) {
			this.past.push(current)
			this.nodes += current.nodes.length
		}
		return d
	}

	/** Takes back the last recorded state without making it redoable: for a cancelled gesture. */
	drop(): D | undefined {
		const d = this.past.pop()
		if (d) this.nodes -= d.nodes.length
		return d
	}

	clear() {
		this.past.length = this.future.length = this.nodes = 0
	}

	/** Steps that can be undone. */
	get depth() {
		return this.past.length
	}
	get canUndo() {
		return this.past.length > 0
	}
	get canRedo() {
		return this.future.length > 0
	}
}
