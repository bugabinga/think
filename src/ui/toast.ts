import { $, h } from "./dom"

let timer = 0

/** A short message at the top. With actions it stays until one is chosen. */
export function toast(message: string, actions: [string, () => void][] = [], ms = 2600) {
	const el = $("toast")
	clearTimeout(timer)
	const hide = () => el.classList.remove("show")
	el.replaceChildren(
		h("span", {}, message),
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
	if (!actions.length) timer = window.setTimeout(hide, ms)
}
