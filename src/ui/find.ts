import type { App } from "../app"
import { h } from "./dom"

/**
 * Finds nodes by name or note: what matches is selected as you type, and brought into view. Enter keeps that
 * selection, Escape goes back to the one before, view included.
 */
export class Finder {
	private before = { sel: [] as number[], view: { x: 0, y: 0, z: 1 } }
	/** The query matches nothing: Enter has nothing to keep. */
	private none = false
	private readonly input = h("input", {
		type: "search",
		placeholder: "Find",
		"aria-label": "Find in names and notes",
		spellcheck: "false",
		autocomplete: "off",
	})
	private readonly count = h("span", { class: "count", "aria-live": "polite" })
	readonly el = h("div", { class: "find glass", hidden: true }, this.input, this.count)

	constructor(
		private app: App,
		private fit: (nodes: number[]) => void,
	) {
		this.input.addEventListener("input", () => this.search())
		this.input.addEventListener("keydown", (e) => {
			if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return
			e.preventDefault()
			e.stopPropagation() // ends finding, and nothing else
			if (e.key === "Escape") this.back(true)
			else if (this.none) return // nothing to keep: the query stays, to be fixed
			this.input.blur()
		})
		this.input.addEventListener("blur", () => {
			this.el.hidden = true
		})
	}

	open() {
		const { app } = this
		this.before = { sel: [...app.selNodes], view: { ...app.view } }
		this.el.hidden = false
		this.input.focus()
		this.input.select()
		if (this.input.value) this.search()
	}

	private search() {
		const { app } = this
		const g = app.g
		const q = this.input.value.trim().toLocaleLowerCase()
		const found: number[] = []
		if (q)
			for (let i = 0; i < g.nodeEnd; i++)
				if (
					g.alive(i) &&
					(g.title[i].toLocaleLowerCase().includes(q) || g.note[i].toLocaleLowerCase().includes(q))
				)
					found.push(i)
		this.none = !!q && !found.length
		this.count.textContent = !q ? "" : this.none ? "none" : `${found.length}`
		if (!found.length) return this.back(true) // nothing found: back to what was selected, and where
		app.select(found)
		this.fit(found)
	}

	/** The selection from before finding, of what still exists; and the view, if `view`. */
	private back(view: boolean) {
		const { app } = this
		app.select(this.before.sel.filter((i) => app.g.alive(i)))
		if (!view) return
		Object.assign(app.view, this.before.view)
		app.moved()
	}
}
