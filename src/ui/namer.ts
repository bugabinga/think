import { type App, now } from "../app"
import { LIMITS } from "../core/doc"
import { DOUBLE_TAP } from "../timing"
import type { Renderer } from "../view/render"
import { coarse, h } from "./dom"

/**
 * Keys that mean nothing in the empty name of a node never named: they end naming and act on the canvas
 * (move on, select all). Not when held, nor in a rename. Never Backspace or Delete: clearing a name must
 * not go on to delete the node.
 */
const passes = (e: KeyboardEvent) =>
	!e.repeat && (e.metaKey || e.ctrlKey ? /^a$/i.test(e.key) : /^(Home|Arrow)/.test(e.key))

/** Undo and redo always belong to the canvas: naming is one of its undo steps, not a text field's. */
const history = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key)

/**
 * Names a node in place: an input laid over its label, so the canvas neither moves nor is covered while
 * ideas are captured. Enter or a tap elsewhere ends it, Escape takes the name back. Being a real input,
 * it takes paste and IME.
 */
export class Namer {
	private node = -1
	/** The name before, for Escape to go back to; it is typed as a draft, recorded for undo once done. */
	private was = ""
	private cancelled = false
	/** Naming ended by moving on (Escape, an arrow): a node just placed and still unnamed goes too. */
	private dropBlank = false
	/** The placement (its undo step) whose naming once ended otherwise (Enter, a click): it stays, unnamed. */
	private kept = -1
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
		this.el.addEventListener("input", () => {
			app.setTitle(this.node, this.el.value, true)
			this.follow()
		})
		this.el.addEventListener("keydown", (e) => {
			if (e.isComposing) return // Enter or Escape there belongs to the input method
			if (e.key === "Enter" || e.key === "Escape") {
				e.preventDefault()
				e.stopPropagation()
				this.cancelled = this.dropBlank = e.key === "Escape"
				this.el.blur()
			} else if (history(e))
				this.el.blur() // on to the canvas's handler
			else if (!this.el.value && !this.was) {
				if (e.key === " ")
					e.preventDefault() // a name never starts with a space
				else if (passes(e)) {
					this.dropBlank = !e.ctrlKey && !e.metaKey // moving on from it, not taking it along
					this.el.blur() // on to the canvas's handler
				}
			}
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
		this.was = this.app.g.title[i]
		this.opened = now()
		this.cancelled = this.dropBlank = false
		if (text !== undefined) this.app.setTitle(i, text, true)
		this.node = this.r.naming = i
		this.el.value = this.app.g.title[i]
		this.el.hidden = false
		this.place()
		this.el.focus()
		// a rename: typing replaces the name, arrows keep it; a finger, with no arrows, adds to it
		if (text === undefined && !coarse()) this.el.select()
		else this.el.setSelectionRange(this.el.value.length, this.el.value.length)
	}

	/** A name growing past the screen's edge brings the view along: the node, not its whole group. */
	private follow() {
		this.app.follow = [this.node]
		this.app.wake([this.node]) // the view follows while the frame loop runs
	}

	private close() {
		const i = this.node
		if (i < 0) return
		const app = this.app
		if (app.g.alive(i)) {
			const name = app.g.title[i]
			app.setTitle(i, this.was, true)
			// recorded as one step: with the placement, if it is a node just placed
			if (!this.cancelled) app.setTitle(i, name)
			// unnamed, and the placement still the last undo step: take it back, as if the click never happened;
			// unless its naming ended once before, keeping it
			const placing = app.fresh === i && app.history.pushes === app.placedAt
			if (this.dropBlank && placing && !app.g.title[i] && this.kept !== app.placedAt) app.revert()
			else if (placing) this.kept = app.placedAt
		}
		app.seal()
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
