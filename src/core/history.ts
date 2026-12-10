import type { Doc } from "./doc"

/** Undo steps kept; older ones are forgotten. */
const DEPTH = 500

/** Undo/redo over whole-document snapshots. Strings are shared between snapshots, so they are cheap. */
export class History {
	private past: Doc[] = []
	private future: Doc[] = []

	/** Records the state before a change. */
	push(before: Doc) {
		if (this.past.push(before) > DEPTH) this.past.shift()
		this.future.length = 0
	}

	undo(current: Doc): Doc | undefined {
		const d = this.past.pop()
		if (d) this.future.push(current)
		return d
	}

	redo(current: Doc): Doc | undefined {
		const d = this.future.pop()
		if (d) this.past.push(current)
		return d
	}

	/** Takes back the last recorded state without making it redoable: for a cancelled gesture. */
	drop(): Doc | undefined {
		return this.past.pop()
	}

	clear() {
		this.past.length = this.future.length = 0
	}

	get canUndo() {
		return this.past.length > 0
	}
	get canRedo() {
		return this.future.length > 0
	}
}
