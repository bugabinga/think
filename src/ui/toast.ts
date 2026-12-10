import { $, h } from "./dom"

let timer = 0
let shown = 0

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
