import { type App, now } from "../app"
import { LIMITS } from "../core/doc"
import { DOUBLE_TAP } from "../input"
import type { Renderer } from "../view/render"
import { h } from "./dom"

/**
 * Keys that mean nothing in the empty name of a node never named: they end naming and act on the canvas
 * (pan, delete...). Not when held, nor in a rename: clearing a name must not go on to delete the node.
 */
const passes = (e: KeyboardEvent) =>
	e.repeat
		? false
		: e.metaKey || e.ctrlKey
			? /^[zya]$/i.test(e.key)
			: e.key === " " || /^(Home|Arrow)/.test(e.key) // never Backspace or Delete: a name field never deletes

/** Undo and redo always belong to the canvas: naming is one of its undo steps, not a text field's. */
const history = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key)

/**
 * Names a node in place: an input laid over its label, so the canvas neither moves nor is covered while
 * ideas are captured. Enter or a tap elsewhere ends it, Escape takes the name back. Being a real input,
 * it takes paste and IME.
 */
export class Namer {
	private node = -1
	/** Where naming began, for Escape to go back to. */
	private mark = { title: "", pushes: 0 }
	private cancelled = false
	private opened = 0
	/** A double tap on the node, its second tap landing on the name: open the node. */
	onOpen = () => {}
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
			if (e.isComposing) return // Enter or Escape there belongs to the input method
			if (e.key === "Enter" || e.key === "Escape") {
				e.preventDefault()
				e.stopPropagation()
				this.cancelled = e.key === "Escape"
				this.el.blur()
			} else if (history(e) || (!this.el.value && !this.mark.title && passes(e))) this.el.blur() // on to the canvas's handler
		})
		this.el.addEventListener("blur", () => this.close())
		// a tap on a selected node opened this: a second tap, now on the name, makes it a double tap
		this.el.addEventListener("pointerdown", (e) => {
			if (now() - this.opened > DOUBLE_TAP) return
			e.preventDefault()
			this.el.blur()
			this.onOpen()
		})
	}

	/** Starts naming node `i`, optionally replacing its title with the first typed `text`. */
	open(i: number, text?: string) {
		this.mark = this.app.markTitle(i)
		this.opened = now()
		this.cancelled = false
		if (text !== undefined) this.app.setTitle(i, text)
		this.node = this.r.naming = i
		this.el.value = this.app.g.title[i]
		this.el.hidden = false
		this.place()
		this.el.focus()
		if (text === undefined) this.el.select() // a rename: typing replaces the name, arrows keep it
	}

	private close() {
		const i = this.node
		if (i < 0) return
		if (this.cancelled) this.app.cancelTitle(i, this.mark)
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
