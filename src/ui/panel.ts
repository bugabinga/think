import type { App } from "../app"
import { LINK_NAMES, Link } from "../core/graph"
import { COLOR_NAMES, type Palette } from "../view/theme"
import { h, svg } from "./dom"
import { FLIP, LINK_GLYPHS, NOTES, TRASH } from "./icons"

const plural = (n: number, word: string) => (n ? `${n} ${word}${n > 1 ? "s" : ""}` : "")

/** The floating toolbar for the selection: colour, link type, direction, notes, delete. */
export function renderPanel(el: HTMLElement, app: App, pal: Palette, openNotes: () => void) {
	const { g, selNodes: N, selLinks: E } = app
	const show = (N.size > 0 || E.size > 0) && !app.dragging
	el.classList.toggle("show", show)
	if (!show) return
	let label = [plural(N.size, "node"), plural(E.size, "link")].filter(Boolean).join(" · ")
	const parts: Node[] = []
	if (N.size) {
		let c = -1
		for (const i of N) c = c === -1 || c === g.color[i] ? g.color[i] : -2
		parts.push(
			h(
				"span",
				{ class: "row" },
				...pal.colors.map((col, k) =>
					h("button", {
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
	}
	if (E.size) {
		let t = -1
		let depends = false
		for (const e of E) {
			if (g.type[e] === Link.Depends) depends = true
			t = t === -1 || t === g.type[e] ? g.type[e] : -2
		}
		label += ` · ${t >= 0 ? LINK_NAMES[t] : "mixed"}`
		const types = LINK_NAMES.map((name, k) => {
			const b = h("button", {
				class: `tool${t === k ? " on" : ""}`,
				title: name,
				"aria-label": name,
				"aria-pressed": t === k ? "true" : "false",
				onclick: () => app.setType(k as Link),
			})
			b.append(svg(LINK_GLYPHS[k]))
			return b
		})
		parts.push(h("span", { class: "row" }, ...types))
		if (depends) {
			const b = h("button", {
				class: "tool",
				title: "Flip direction",
				"aria-label": "Flip direction",
				onclick: () => app.flip(),
			})
			b.append(svg(FLIP))
			parts.push(b)
		}
	}
	if (N.size === 1) {
		const b = h("button", {
			class: "tool",
			title: "Notes (Enter)",
			"aria-label": "Notes",
			onclick: openNotes,
		})
		b.append(svg(NOTES))
		parts.push(b)
	}
	const del = h("button", {
		class: "tool danger",
		title: "Delete (Del)",
		"aria-label": "Delete",
		onclick: () => app.deleteSelection(),
	})
	del.append(svg(TRASH))
	del.firstElementChild?.setAttribute("class", "sq")
	el.replaceChildren(h("span", { class: "count" }, label), ...parts, del)
}
