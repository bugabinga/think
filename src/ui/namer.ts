import type { App } from "../app"
import { LIMITS } from "../core/doc"
import type { Renderer } from "../view/render"
import { h } from "./dom"

/**
 * Keys that mean nothing in an empty name: they end naming and act on the canvas (pan, delete, undo...).
 * Not when held: Backspace held to clear the name must not go on to delete the node.
 */
const passes = (e: KeyboardEvent) =>
	e.repeat
		? false
		: e.metaKey || e.ctrlKey
			? /^[zya]$/i.test(e.key)
			: e.key === " " || /^(Delete|Backspace|Home|Arrow)/.test(e.key)

/** Undo and redo always belong to the canvas: naming is one of its undo steps, not a text field's. */
const history = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key)

/**
 * Names a node in place: an input laid over its label, so the canvas neither moves nor is covered while
 * ideas are captured. Enter or a tap elsewhere ends it, Escape takes the name back. Being a real input,
 * it takes paste and IME.
 */
export class Namer {
	private node = -1
	/** The title before naming, and the undo depth then: Escape puts both back. */
	private before = ""
	private depth = 0
	private cancelled = false
	private readonly el = h("input", {
		class: "namer",
		hidden: true,
		maxlength: LIMITS.title,
		placeholder: "Name",
		"aria-label": "Name",
		spellcheck: "false",
		autocomplete: "off",
	})

	constructor(
		private app: App,
		private r: Renderer,
	) {
		document.body.append(this.el)
		this.el.addEventListener("input", () => app.setTitle(this.node, this.el.value))
		this.el.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === "Escape") {
				e.preventDefault()
				e.stopPropagation()
				this.cancelled = e.key === "Escape"
				this.el.blur()
			} else if (history(e) || (!this.el.value && passes(e))) this.el.blur() // on to the canvas's handler
		})
		this.el.addEventListener("blur", () => this.close())
	}

	/** Starts naming node `i`, optionally replacing its title with the first typed `text`. */
	open(i: number, text?: string) {
		this.before = this.app.g.title[i]
		this.depth = this.app.history.depth
		this.cancelled = false
		if (text !== undefined) this.app.setTitle(i, text)
		this.node = this.r.naming = i
		this.el.value = this.app.g.title[i]
		this.el.hidden = false
		this.place()
		this.el.focus()
	}

	private close() {
		const i = this.node
		if (i < 0) return
		if (this.cancelled && this.app.g.alive(i) && this.app.g.title[i] !== this.before) {
			this.app.setTitle(i, this.before)
			if (this.app.history.depth > this.depth) this.app.history.drop() // the step naming made: none now
		}
		this.app.seal()
		this.node = this.r.naming = -1
		this.el.hidden = true
		this.app.dirty = true
	}

	/** Follows the node on screen; called after each frame drawn. Ends once the node is gone or deselected. */
	place() {
		const i = this.node
		if (i < 0) return
		if (!this.app.g.alive(i) || !this.app.selNodes.has(i)) return this.el.blur()
		const b = this.r.labelBox(i) // never smaller than readable, however far out the canvas is zoomed
		this.el.style.width = `${b.w}px`
		this.el.style.transform = `translate(${b.x}px,${b.y}px) scale(${b.z})`
		this.el.style.color = b.ink
	}
}
