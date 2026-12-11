import type { App } from "../app"
import { h } from "./dom"

/**
 * Finds nodes by name: what matches is selected as you type, and brought into view. Enter keeps that
 * selection, Escape goes back to the one before, view included.
 */
export class Finder {
	private before = { sel: [] as number[], view: { x: 0, y: 0, z: 1 } }
	private readonly input = h("input", {
		type: "search",
		placeholder: "Find by name",
		"aria-label": "Find by name",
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
			if (e.key === "Escape") {
				app.select(this.before.sel)
				Object.assign(app.view, this.before.view)
				app.moved()
			}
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
		if (!q) {
			this.count.textContent = ""
			return app.select(this.before.sel)
		}
		const found: number[] = []
		for (let i = 0; i < g.nodeEnd; i++)
			if (g.alive(i) && g.title[i].toLocaleLowerCase().includes(q)) found.push(i)
		this.count.textContent = found.length ? `${found.length}` : "none"
		app.select(found)
		if (found.length) this.fit(found)
	}
}
