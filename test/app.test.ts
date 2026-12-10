import { describe, expect, it } from "vitest"
import { App } from "../src/app"

const app = () => new App((title) => 30 + title.length * 7)

describe("app", () => {
	it("a placed node is selected, but not as a selection you chose", () => {
		const a = app()
		const n = a.addNode(0, 0)
		expect([[...a.selNodes], a.fresh]).toEqual([[n], n])
		const m = a.addNode(200, 0)
		expect([[...a.selNodes], a.fresh]).toEqual([[m], m])
		a.toggleNode(n) // adding to it: the fresh node is not part of it
		expect([[...a.selNodes], a.fresh]).toEqual([[n], -1])
		a.select([m])
		expect(a.fresh).toBe(-1)
	})
	it("typing a title is one undo step; the next edit is its own", () => {
		const a = app()
		const n = a.addNode(0, 0)
		for (const t of ["I", "Id", "Idea"]) a.setTitle(n, t)
		a.select([n])
		a.setTitle(n, "Idea!")
		a.undo()
		expect(a.g.title[n]).toBe("Idea")
		a.undo()
		expect(a.g.title[n]).toBe("")
		a.undo()
		expect(a.g.nodeCount).toBe(0)
	})
	it("undo keeps the selected nodes that still exist", () => {
		const a = app()
		const n = a.addNode(0, 0)
		a.setColor(3)
		a.undo()
		expect([a.g.color[n], [...a.selNodes]]).toEqual([0, [n]])
	})
	it("revert takes back a gesture with nothing to redo", () => {
		const a = app()
		const n = a.addNode(0, 0)
		a.commit()
		a.g.x[n] = 500
		a.revert()
		expect([a.g.x[n], a.history.canRedo]).toEqual([0, false])
	})
	it("titles are clipped without splitting a surrogate pair", () => {
		const a = app()
		const n = a.addNode(0, 0)
		a.setTitle(n, `${"x".repeat(199)}😀`)
		expect(a.g.title[n]).toBe("x".repeat(199))
	})
})
