import { describe, expect, it } from "vitest"
import { App } from "../src/app"
import { rank } from "../src/icons/source"
import { freeSpot, type KeyHost, keyCommand, reveal, step } from "../src/keys"

const app = () => new App()

describe("keyboard navigation", () => {
	it("an arrow moves to the nearest node that way; Shift adds it, last", () => {
		const a = app()
		const c = a.addNode(0, 0)
		const r = a.addNode(200, 10)
		a.addNode(400, 0)
		const u = a.addNode(0, -200)
		a.select([c])
		step(a, 800, 600, "right")
		expect([...a.selNodes]).toEqual([r])
		step(a, 800, 600, "left")
		step(a, 800, 600, "up", true)
		expect([...a.selNodes]).toEqual([c, u])
	})
	it("unbound text does not edit; N still places when the selected node is untitled", () => {
		const a = app()
		a.addNode(0, 0)
		const host: KeyHost = {
			w: 800,
			h: 600,
			place: (x, y) => a.addNode(x, y),
			open() {},
			find() {},
			help() {},
		}
		const key = (key: string) => keyCommand(a, { key } as KeyboardEvent, host)
		expect(key("x")).toBe(false)
		expect(key("n")).toBe(true)
		expect(a.g.nodeCount).toBe(2)
		expect([...a.selNodes]).toEqual([1])
	})
	it("a new node's spot overlaps none", () => {
		const a = app()
		for (let k = 0; k < 20; k++) {
			const [x, y] = freeSpot(a)
			for (let i = 0; i < a.g.nodeEnd; i++)
				expect(Math.abs(a.g.x[i] - x) >= 90 || Math.abs(a.g.y[i] - y) >= 90).toBe(true)
			a.addNode(x, y)
		}
	})
	it("reveal pans only to a node out of view", () => {
		const a = app()
		const n = a.addNode(100, 0)
		const far = a.addNode(5000, 0)
		reveal(a, 800, 600, n)
		expect(a.view.x).toBe(0)
		reveal(a, 800, 600, far)
		expect([a.view.x, a.follow]).toEqual([5000, []])
	})
})

describe("icon search", () => {
	it("ranks exact, then prefix, then word start, then anywhere", () => {
		const items = ["house", "lighthouse", "house-plus", "big house", "houses"]
		expect(rank(items, "house", (s) => s, 10)).toEqual([
			"house",
			"house-plus",
			"houses",
			"big house",
			"lighthouse",
		])
		expect(rank(items, "", (s) => s, 2)).toEqual(["house", "lighthouse"])
	})
	it("Alt+arrows are left to the browser: back and forward", () => {
		const a = app()
		a.select([a.addNode(0, 0)])
		a.addNode(200, 0)
		const host = { w: 800, h: 600 } as KeyHost
		const key = (key: string, altKey: boolean) => keyCommand(a, { key, altKey } as KeyboardEvent, host)
		expect(key("ArrowLeft", true)).toBe(false)
		expect(key("Home", true)).toBe(false)
		expect(key("ArrowRight", false)).toBe(true)
	})
	it("+ and - zoom about the middle, 0 back to natural size", () => {
		const a = app()
		const host = { w: 800, h: 600 } as KeyHost
		const key = (key: string) => keyCommand(a, { key } as KeyboardEvent, host)
		key("+")
		expect(a.view.z).toBeCloseTo(1.25)
		key("-")
		key("-")
		expect(a.view.z).toBeCloseTo(0.8)
		key("0")
		expect(a.view.z).toBe(1)
	})
})
