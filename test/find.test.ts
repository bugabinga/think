import { expect, it, vi } from "vitest"
import { App } from "../src/app"
import { Finder } from "../src/ui/find"

// Only element creation and focus are doubled. Dispatch the input's events to the real Finder and App.
vi.mock("../src/ui/dom", () => ({
	h: (_tag: string, attrs: object, ...children: unknown[]) =>
		Object.assign(new EventTarget(), attrs, {
			children,
			value: "",
			focus() {},
			select() {},
			blur(this: EventTarget) {
				this.dispatchEvent(new Event("blur"))
			},
		}),
}))

it("Escape restores view, nodes and surviving links, not a recycled link slot", () => {
	const app = new App()
	const { g } = app
	const [a, b, c] = Array.from({ length: 3 }, () => g.addNode(0, 0))
	g.title[c] = "match"
	const keep = g.addLink(a, b)
	const gone = g.addLink(b, c)
	app.select([a], [keep, gone])
	const finder = new Finder(app, () => {
		app.view.x = 100
	})
	finder.open()
	const input = finder.el.children[0] as HTMLInputElement
	input.value = "match"
	input.dispatchEvent(new Event("input"))
	expect([[...app.selNodes], [...app.selLinks], app.view.x]).toEqual([[c], [], 100])
	g.removeLink(gone)
	expect(g.addLink(a, c)).toBe(gone)
	input.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }))
	expect([[...app.selNodes], [...app.selLinks], app.view.x, finder.el.hidden]).toEqual([[a], [keep], 0, true])
})
