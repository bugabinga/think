import type { App } from "../app"
import { LINK_NAMES, Link } from "../core/graph"
import { COLOR_NAMES, type Palette } from "../view/theme"
import { h, iconButton } from "./dom"
import { FLIP, LINK_GLYPHS, NOTES, TRASH } from "./icons"
import { deleteSelected } from "./toast"

const plural = (n: number, word: string) => (n ? `${n} ${word}${n > 1 ? "s" : ""}` : "")

/** A node's name for the toolbar: short, and never blank. */
const name = (title: string) => {
	const parts = Array.from(title)
	return !parts.length ? "Untitled" : parts.length > 24 ? `${parts.slice(0, 23).join("")}…` : title
}

const shown = new WeakMap<HTMLElement, string>()

/**
 * The floating toolbar for the selection: colour, link type, direction, notes, delete. Rebuilt only
 * when what it shows changes, keeping keyboard focus on the same control.
 */
export function renderPanel(el: HTMLElement, app: App, pal: Palette, openSheet: () => void) {
	const { g, selNodes: N, selLinks: E } = app
	const show = (N.size > 0 || E.size > 0) && !app.dragging
	el.classList.toggle("show", show)
	if (!show) {
		if (el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur() // not lost on a hidden button
		return
	}
	let c = -1
	for (const i of N) c = c === -1 || c === g.color[i] ? g.color[i] : -2
	let t = -1
	let depends = false
	for (const e of E) {
		if (g.type[e] === Link.Depends) depends = true
		t = t === -1 || t === g.type[e] ? g.type[e] : -2
	}
	const one = E.size === 1 && !N.size && t === Link.Depends ? (E.values().next().value as number) : -1
	const label =
		one >= 0
			? `${name(g.title[g.a[one]])} → ${name(g.title[g.b[one]])}` // which way it points, in words
			: [plural(N.size, "node"), plural(E.size, "link"), E.size ? (t >= 0 ? LINK_NAMES[t] : "mixed") : ""]
					.filter(Boolean)
					.join(" · ")
	const key = [label, c, t, depends, pal.colors.join()].join("|")
	if (shown.get(el) === key) return
	shown.set(el, key)

	const parts: Node[] = [
		one >= 0
			? // each name gives way on its own: the arrow between them always shows
				h(
					"span",
					{ class: "count dep", title: label },
					h("span", {}, name(g.title[g.a[one]])),
					"→",
					h("span", {}, name(g.title[g.b[one]])),
				)
			: h("span", { class: "count" }, label),
	]
	if (N.size)
		parts.push(
			h(
				"span",
				{ class: "row" },
				...pal.colors.map((col, k) =>
					h("button", {
						type: "button",
						class: `swatch${c === k ? " on" : ""}`,
						style: `--c:${col}`,
						title: COLOR_NAMES[k],
						"aria-label": COLOR_NAMES[k],
						"aria-pressed": c === k ? "true" : "false",
						onclick: () => app.setColor(k),
					}),
				),
			),
		)
	if (E.size) {
		const types = LINK_NAMES.map((name, k) =>
			iconButton(LINK_GLYPHS[k], name, () => app.setType(k as Link), {
				class: `tool${t === k ? " on" : ""}`,
				"aria-pressed": t === k ? "true" : "false",
			}),
		)
		parts.push(h("span", { class: "row" }, ...types))
		if (depends) parts.push(iconButton(FLIP, "Flip direction", () => app.flip()))
	}
	if (N.size + E.size === 1) {
		const action = E.size ? "Edit link label" : "Notes"
		parts.push(iconButton(NOTES, action, openSheet, { class: "tool sq", title: `${action} (Enter)` }))
	}
	parts.push(
		iconButton(TRASH, "Delete", () => deleteSelected(app), {
			class: "tool danger sq",
			title: "Delete (Del)",
		}),
	)

	const focused = el.contains(document.activeElement)
		? document.activeElement?.getAttribute("aria-label")
		: null
	el.replaceChildren(...parts)
	if (focused) el.querySelector<HTMLElement>(`[aria-label="${focused}"]`)?.focus()
}
