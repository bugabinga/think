import type { App } from "../app"
import { LIMITS } from "../core/doc"
import { drawIcon, type IconSource, SOURCES } from "../icons"
import { DOUBLE_TAP } from "../timing"
import { coarse, h, phone, svg } from "./dom"
import { CLOSE, SMILE } from "./icons"
import { markdown } from "./markdown"

/** A small canvas showing an icon reference. */
function iconCanvas(ref: string, color: string, size = 22) {
	const dpr = Math.min(devicePixelRatio || 1, 2)
	const c = h("canvas", { width: size * dpr, height: size * dpr, "aria-hidden": "true" })
	const ctx = c.getContext("2d") as CanvasRenderingContext2D
	ctx.scale(dpr, dpr)
	ctx.fillStyle = color
	drawIcon(ctx, ref, size / 2, size / 2, size, color)
	return c
}

const ink = () => getComputedStyle(document.body).color

type TextField = HTMLInputElement | HTMLTextAreaElement
type TextEdit = { seen: string; writing: boolean; composing: boolean; superseded: boolean }

/**
 * The node sheet: title, icon and markdown notes of the selected node. All node content is edited here. Stays open while one node after another is selected; closes when none is.
 */
export class Sheet {
	open = false
	private node = -1
	private link = -1
	private editing = false
	private lastIcon = ""
	private lastNote = ""
	private fields = new WeakMap<TextField, TextEdit>()
	private picking = false
	private source: IconSource = SOURCES[0]
	private query = ""
	/** A press began in the sheet since it opened, and when it opened (see the notes' click). */
	private pressed = false
	private shownAt = 0

	constructor(
		private el: HTMLElement,
		private app: App,
	) {
		el.addEventListener("pointerdown", (e) => {
			this.pressed = true
			if (e.pointerType === "touch" && (e.target as Element).closest("header") && phone()) this.pull(e)
		})
		// grown with its notes, it keeps its node in sight still
		new ResizeObserver(
			() => this.open && this.node >= 0 && this.onShow(this.node, el.getBoundingClientRect(), true),
		).observe(el)
		el.addEventListener("keydown", (e) => {
			if (e.key !== "Escape") return
			e.stopPropagation() // one layer at a time: the notes editor, the icon picker, then the sheet
			if (this.editing) {
				;(document.activeElement as HTMLElement).blur()
				this.el.querySelector<HTMLElement>(".md")?.focus() // back where the editor was opened
			} else if (this.picking) {
				this.picking = false
				this.build()
				this.el.querySelector<HTMLElement>(".icon-btn")?.focus()
			} else this.close()
		})
	}

	/** A bottom sheet pulled down by its header goes away. */
	private pull(down: PointerEvent) {
		const { style } = this.el
		const dy = (e: PointerEvent) => Math.max(0, e.clientY - down.clientY)
		const move = (e: PointerEvent) => {
			if (e.pointerId !== down.pointerId) return // another finger: not this pull
			style.transform = dy(e) > 8 ? `translateY(${dy(e)}px)` : ""
		}
		const up = (e: PointerEvent) => {
			if (e.pointerId !== down.pointerId) return
			removeEventListener("pointermove", move)
			removeEventListener("pointerup", up)
			removeEventListener("pointercancel", up)
			style.transform = ""
			if (e.type === "pointerup" && dy(e) > 80) this.close()
		}
		addEventListener("pointermove", move)
		addEventListener("pointerup", up)
		addEventListener("pointercancel", up)
	}

	toggle() {
		this.open ? this.close() : this.show()
	}

	/** Called once the sheet is open, with the node it shows: to keep that node in sight. */
	onShow = (_node: number, _sheet: DOMRect, _again = false) => {}
	/** Called when the sheet closes. */
	onClose = () => {}

	show() {
		this.open = true
		this.pressed = false
		this.shownAt = performance.now()
		this.sync()
		if (this.node >= 0) this.onShow(this.node, this.el.getBoundingClientRect())
		// on touch, no keyboard rising over every sheet opened: the title is a tap away
		if (coarse()) return this.el.focus()
		const t = this.el.querySelector<HTMLInputElement>(".title")
		t?.focus()
		t?.setSelectionRange(t.value.length, t.value.length)
	}

	close() {
		if (!this.open) return
		this.open = false
		this.node = this.link = -1
		this.editing = this.picking = false
		this.el.hidden = true
		if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
		this.onClose()
	}

	/** Follows selection and synchronizes room fields without replacing their controls. */
	sync() {
		if (!this.open) return
		const { selNodes, selLinks, g } = this.app
		const e = selLinks.values().next().value
		if (!selNodes.size && selLinks.size === 1 && e !== undefined && g.linkAlive[e]) {
			this.el.hidden = false
			if (this.link !== e) {
				this.node = -1
				this.link = e
				this.editing = this.picking = false
				const field = this.titleField(
					"Link label",
					() => g.linkLabels.get(e) ?? "",
					(text) => this.app.setLinkLabel(e, text),
				)
				this.el.setAttribute("aria-label", "Link")
				this.el.replaceChildren(h("header", {}, field), this.closeButton())
			} else {
				const field = this.el.querySelector<HTMLInputElement>(".title")
				this.syncText(field, g.linkLabels.get(e) ?? "")
			}
			return
		}
		this.link = -1
		const i = selNodes.values().next().value
		if (i === undefined || selNodes.size !== 1 || selLinks.size || !g.alive(i)) return this.close()
		this.el.hidden = false
		const changedNode = i !== this.node
		const changedIcon = this.lastIcon !== g.icon[i]
		const changedNote = this.lastNote !== g.note[i]
		this.node = i
		this.lastIcon = g.icon[i]
		this.lastNote = g.note[i]
		if (changedNode) {
			this.editing = this.picking = false
			return this.build()
		}
		if (this.app.roomEditing) {
			this.syncText(this.el.querySelector<HTMLInputElement>(".title"), g.title[i])
			if (this.editing) this.syncText(this.el.querySelector<HTMLTextAreaElement>(".note"), g.note[i])
			else if (changedNote) {
				const body = this.el.querySelector<HTMLElement>(".body")
				if (body) this.note(body)
			}
			const icon = changedIcon && this.el.querySelector(".icon-btn")
			if (icon) this.paintIcon(icon)
			return
		}
		if (this.editing || this.picking) return
		if (changedIcon || changedNote) return this.build()
		this.syncText(this.el.querySelector<HTMLInputElement>(".title"), g.title[i])
	}

	private titleField(label: string, read: () => string, write: (value: string) => void) {
		const field = h("input", {
			class: "title",
			placeholder: label,
			maxlength: LIMITS.title,
			"aria-label": label,
			spellcheck: "false",
			onblur: () => this.app.seal(),
			onkeydown: (e) => {
				const k = e as KeyboardEvent
				if (k.key === "Enter" && !k.isComposing) (e.target as HTMLInputElement).blur()
			},
		})
		this.bindText(field, read, write)
		return field
	}

	private bindText(field: TextField, read: () => string, write: (text: string) => void) {
		field.value = read()
		const edit: TextEdit = { seen: field.value, writing: false, composing: false, superseded: false }
		this.fields.set(field, edit)
		const send = () => {
			edit.writing = true
			try {
				write(field.value)
			} finally {
				edit.writing = false
				edit.seen = read()
			}
		}
		field.addEventListener("compositionstart", () => {
			if (!this.app.roomEditing) return
			edit.composing = true
			edit.superseded = false
		})
		field.addEventListener("compositionend", () => {
			if (!edit.composing) return
			edit.composing = false
			if (!this.el.contains(field)) return
			if (edit.superseded) this.replaceText(field, read())
			else send()
		})
		field.addEventListener("input", (event) => {
			if (this.app.roomEditing) {
				if (!this.el.contains(field)) return
				const input = event as InputEvent
				if (edit.composing || input.isComposing) return
				// Some engines dispatch a final composition input after compositionend.
				if (edit.superseded && input.inputType?.includes("Composition")) {
					this.replaceText(field, read())
					return
				}
				edit.superseded = false
			}
			send()
		})
	}

	private syncText(field: TextField | null, value: string) {
		if (!field) return
		const edit = this.fields.get(field)
		if (!this.app.roomEditing || !edit) {
			if (field !== document.activeElement) this.replaceText(field, value)
			return
		}
		const changed = edit.seen !== value
		edit.seen = value
		if (edit.writing) return // keep the user's raw input when App trims a local title or label
		if (edit.composing) {
			edit.superseded ||= changed
			return
		}
		if (changed || field !== document.activeElement) this.replaceText(field, value)
	}

	private replaceText(field: TextField, value: string) {
		if (field.value === value) return
		const { selectionStart, selectionEnd, selectionDirection, scrollTop } = field
		field.value = value
		if (field === document.activeElement && selectionStart !== null && selectionEnd !== null) {
			field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined)
			field.scrollTop = scrollTop
		}
	}

	private paintIcon(button: Element) {
		const g = this.app.g
		const ref = g.icon[this.node]
		button.replaceChildren(ref ? iconCanvas(ref, ink()) : svg(SMILE))
	}

	private closeButton() {
		return h(
			"button",
			{ class: "icon-btn close", title: "Close (Esc)", "aria-label": "Close", onclick: () => this.close() },
			svg(CLOSE),
		)
	}

	private build() {
		const i = this.node
		const { app } = this
		const g = app.g
		this.el.setAttribute("aria-label", "Node")
		const title = this.titleField(
			"Title",
			() => g.title[i],
			(text) => {
				const radius = g.radius(i)
				app.setTitle(i, text)
				if (g.radius(i) > radius) this.onShow(i, this.el.getBoundingClientRect(), true)
			},
		)
		const iconBtn = h("button", {
			class: "icon-btn",
			title: "Icon",
			"aria-label": "Icon",
			"aria-expanded": this.picking ? "true" : "false",
			onclick: () => {
				this.picking = !this.picking
				this.build()
			},
		})
		this.paintIcon(iconBtn)
		const had = this.el.contains(document.activeElement) // a rebuild must not drop focus to the canvas
		const body = h("div", { class: "body" })
		// the notes fill the body: a click anywhere in it, around them too, edits them
		body.addEventListener("click", (e) => {
			if (e.target === body && !this.editing) body.querySelector<HTMLElement>(".md")?.click()
		})
		this.el.replaceChildren(
			h("header", {}, iconBtn, title),
			...(this.picking ? [this.picker()] : []),
			body,
			this.closeButton(), // drawn in the header's corner, reached after the notes
		)
		if (had && !this.picking) iconBtn.focus() // an icon picked, or the picker closed: back where it opened
		this.note(body)
	}

	private picker() {
		const { app } = this
		const i = this.node
		const choose = (ref: string) => {
			app.setIcon(i, ref)
			this.picking = false
			this.build()
		}
		const grid = h("div", { class: "grid", role: "listbox", "aria-label": "Icons" })
		const fill = () => {
			const color = ink()
			const items = this.source.search(this.query, 240)
			if (!items.length) return grid.replaceChildren(h("p", { class: "none" }, "No matches"))
			grid.replaceChildren(
				...items.map((it) => {
					const b = h("button", {
						title: it.label,
						"aria-label": it.label,
						role: "option",
						onclick: () => choose(it.ref),
					})
					b.append(iconCanvas(it.ref, color))
					return b
				}),
			)
		}
		const search = h("input", {
			type: "search",
			placeholder: `Search ${this.source.label.toLowerCase()}`,
			value: this.query,
			"aria-label": "Search icons",
			oninput: (e) => {
				this.query = (e.target as HTMLInputElement).value
				fill()
			},
		})
		const tabs = h(
			"div",
			{ class: "tabs" },
			...SOURCES.map((s) =>
				h(
					"button",
					{
						class: `tool${s === this.source ? " on" : ""}`,
						onclick: () => {
							this.source = s
							this.build()
						},
					},
					s.label,
				),
			),
			h("button", { class: "tool", onclick: () => choose("") }, "None"),
		)
		this.source.load().then(fill, () => grid.replaceChildren("Icons are unavailable offline."))
		// the last search, ready to be typed over; on touch no keyboard unasked: it would cover the icons
		if (!coarse())
			queueMicrotask(() => {
				search.focus()
				search.select()
			})
		return h("div", { class: "picker" }, tabs, search, grid)
	}

	private note(body: HTMLElement) {
		const { app } = this
		const i = this.node
		const text = app.g.note[i]
		if (this.editing) {
			const ta = h("textarea", {
				class: "note",
				placeholder: "Notes, in markdown",
				maxlength: LIMITS.note,
				"aria-label": "Notes",
				spellcheck: "true",
				onblur: () => {
					app.seal()
					this.editing = false
					this.note(body)
				},
			})
			this.bindText(
				ta,
				() => app.g.note[i],
				(value) => app.setNote(i, value),
			)
			body.replaceChildren(ta)
			ta.focus()
			return
		}
		const view = h("div", {
			class: text ? "md" : "md empty",
			tabindex: 0,
			role: "button",
			"aria-label": "Edit notes",
		})
		const edit = (e: Event) => {
			// the tap that opened the sheet may end over the notes: a click with no press of its own, just after
			if ((e.target as HTMLElement).closest("a")) return
			if (e.type === "click" && !this.pressed && performance.now() - this.shownAt < DOUBLE_TAP) return
			this.editing = true
			this.note(body)
		}
		view.addEventListener("click", edit)
		view.addEventListener("keydown", (e) => {
			if (e.key !== "Enter" && e.key !== " ") return
			e.preventDefault()
			e.stopPropagation() // the global Enter would refocus the title and close the editor again
			edit(e)
		})
		if (!text) view.textContent = "Add notes…"
		else
			markdown(text).then((html) => {
				if (this.node === i && !this.editing) view.innerHTML = html
			})
		body.replaceChildren(view)
	}
}
