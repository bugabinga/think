import type { App } from "../app"
import { $, h } from "./dom"

let timer = 0
let shown = 0
let listening = false

/** A short message at the top, for `ms` (0: until an action is chosen). */
export function toast(
	message: string | Node,
	actions: [string, () => void][] = [],
	ms = actions.length ? 0 : 2600,
) {
	const el = $("toast")
	clearTimeout(timer)
	const id = ++shown
	const hide = () => id === shown && el.classList.remove("show")
	// Esc puts a message away (a question with it: no answer is Cancel); the key still does its other work
	if (!listening) addEventListener("keydown", (e) => e.key === "Escape" && el.classList.remove("show"), true)
	listening = true
	el.replaceChildren(
		typeof message === "string" ? h("span", {}, message) : message,
		...actions.map(([label, f]) =>
			h(
				"button",
				{
					type: "button",
					class: "act",
					onclick: () => {
						hide()
						f()
					},
				},
				label,
			),
		),
	)
	el.classList.add("show")
	if (ms) timer = window.setTimeout(hide, ms)
	return hide // hides this message, if no other has replaced it
}

const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`

/** Says what a change took away, with a way back: deletes and cuts, however they were made. */
export function undoable(app: App, nodes: number, links: number, cut = "Cut") {
	if (!nodes && !links) return
	// the step this undoes: once another is made or undone, Undo here would take back something else
	const { history } = app
	const step = `${history.pushes}:${history.depth}`
	const current = () => step === `${history.pushes}:${history.depth}`
	const hide = toast(
		nodes
			? `Deleted ${count(nodes, "node")}${links ? ` and ${count(links, "link")}` : ""}`
			: `${cut} ${count(links, "link")}`,
		[["Undo", () => current() && app.undo()]],
		5000,
	)
	const off = app.listen(() => {
		if (current()) return
		hide() // undone, or built on: this Undo is not the way back any more
		off()
	})
}

/** Deletes the selection, saying so. `record` false: the gesture already recorded undo history. */
export function deleteSelected(app: App, record = true) {
	if (app.dragging) return // a second finger on the bin button: what is dragged stays
	const { g, selNodes, selLinks } = app
	const nodes = selNodes.size
	let links = 0 // the selected ones, and those that go with the nodes
	for (let e = 0; e < g.linkEnd; e++)
		if (g.linkAlive[e] && (selLinks.has(e) || selNodes.has(g.a[e]) || selNodes.has(g.b[e]))) links++
	app.deleteSelection(record)
	undoable(app, nodes, links)
}
