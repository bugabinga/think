import type { App } from "../app"
import { type Config, DEFAULTS } from "../core/config"
import { h } from "./dom"

/** Physics sliders, in development builds only. Values persist in localStorage; "Copy" puts them on the clipboard. */
const SLIDERS: [keyof Config | "#", string, number?, number?, number?][] = [
	["#", "General"],
	["spring", "Spring stiffness", 5, 120, 1],
	["damping", "Damping", 0.5, 15, 0.1],
	["repel", "Repulsion", 0, 9000, 50],
	["range", "Repulsion range", 60, 800, 5],
	["rest", "Link length", 10, 300, 5],
	["tear", "Tear strain", 0.3, 3, 0.05],
	["snap", "Link reach, px", 10, 140, 2],
	["#", "Untangle"],
	["freeLink", "Link off free node", 0, 8000, 100],
	["linkLink", "Link–link push", 0, 3000, 50],
	["linkRange", "Link–link range", 20, 300, 5],
	["#", "Group"],
	["cloud", "Cloud opacity", 0, 1, 0.02],
	["groupLen", "Length ×", 0.2, 3, 0.05],
	["groupK", "Stiffness ×", 0.1, 6, 0.05],
	["groupTear", "Tear ×", 0.2, 5, 0.05],
	["cohesion", "Cohesion", 0, 20, 0.5],
	["#", "Depends"],
	["dependsLen", "Length ×", 0.2, 3, 0.05],
	["dependsK", "Stiffness ×", 0.1, 4, 0.05],
	["dependsTear", "Tear ×", 0.2, 5, 0.05],
	["#", "Loose"],
	["looseLen", "Length ×", 0.2, 3, 0.05],
	["looseK", "Stiffness ×", 0.05, 4, 0.05],
	["looseTear", "Tear ×", 0.2, 5, 0.05],
	["#", "Opposes"],
	["opposesLen", "Min distance ×", 0.5, 4, 0.05],
	["opposesK", "Push ×", 0.1, 4, 0.05],
]
const KEY = "think-tune"

export function loadTuning(): Partial<Config> {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? "{}")
	} catch {
		return {}
	}
}

export function tunePanel(el: HTMLElement, app: App) {
	const c = app.cfg
	const save = () => localStorage.setItem(KEY, JSON.stringify(c))
	const build = () =>
		el.replaceChildren(
			h("b", {}, "Physics"),
			...SLIDERS.map(([k, label, min, max, step]) => {
				if (k === "#") return h("i", {}, label)
				const out = h("output", {}, String(c[k]))
				const input = h("input", {
					type: "range",
					min,
					max,
					step,
					value: c[k],
					oninput: (e) => {
						c[k] = +(e.target as HTMLInputElement).value
						out.textContent = String(c[k])
						save()
						app.wake()
					},
				})
				return h("label", {}, label, out, input)
			}),
			h(
				"button",
				{
					class: "btn",
					onclick: () => {
						Object.assign(c, DEFAULTS)
						localStorage.removeItem(KEY)
						build()
						app.wake()
					},
				},
				"Reset",
			),
			h(
				"button",
				{ class: "btn", onclick: () => navigator.clipboard.writeText(JSON.stringify(c, null, "\t")) },
				"Copy values",
			),
		)
	build()
}
