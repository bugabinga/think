import { describe, expect, it } from "vitest"
import { load, parseDoc, toDoc } from "../src/core/doc"
import { F, Graph, Link } from "../src/core/graph"
import { History } from "../src/core/history"
import { topology } from "../src/core/topology"
import { generate } from "./gen"

describe("graph", () => {
	it("recycles slots and keeps pairs unique", () => {
		const g = new Graph()
		const a = g.addNode(0, 0)
		const b = g.addNode(1, 0)
		expect(g.addLink(a, b)).toBe(0)
		expect(g.addLink(b, a)).toBe(-1)
		expect(g.addLink(a, a)).toBe(-1)
		expect(g.degree[a]).toBe(1)
		g.removeNodes([b])
		expect(g.linkCount).toBe(0)
		expect(g.degree[a]).toBe(0)
		expect(g.addNode(5, 5)).toBe(b)
		expect(g.nodeCount).toBe(2)
	})
	it("grows past its initial capacity", () => {
		const g = new Graph()
		for (let i = 0; i < 2000; i++) g.addNode(i, 0)
		for (let i = 1; i < 2000; i++) g.addLink(i - 1, i)
		expect(g.nodeCount).toBe(2000)
		expect(g.linkCount).toBe(1999)
		expect(g.x[1999]).toBe(1999)
	})
	it("inherits colour once, never over a user choice", () => {
		const g = new Graph()
		const a = g.addNode(0, 0)
		const b = g.addNode(0, 0)
		const c = g.addNode(0, 0)
		g.color[b] = 3
		g.inherit(a, b)
		expect(g.color[a]).toBe(3)
		g.color[c] = 5
		g.flags[c] |= F.UserColor
		g.inherit(c, b)
		expect(g.color[c]).toBe(5)
		g.color[b] = 6
		g.inherit(a, b) // a was linked already
		expect(g.color[a]).toBe(3)
	})
})

describe("topology", () => {
	it("finds groups and dependency cycles", () => {
		const g = new Graph()
		for (let i = 0; i < 6; i++) g.addNode(i, 0)
		g.addLink(0, 1)
		g.addLink(1, 2)
		g.addLink(2, 5, Link.Loose)
		const c1 = g.addLink(3, 5, Link.Depends)
		const c2 = g.addLink(5, 4, Link.Depends)
		const c3 = g.addLink(4, 3, Link.Depends)
		const acyclic = g.addLink(0, 3, Link.Depends)
		const t = topology(g)
		expect(t.groups.map((x) => x.nodes.sort())).toEqual([[0, 1, 2]])
		expect([c1, c2, c3, acyclic].map((e) => t.cyclic[e])).toEqual([1, 1, 1, 0])
	})
	it("handles a 100k dependency chain without recursion", () => {
		const g = new Graph()
		const n = 100_000
		for (let i = 0; i < n; i++) g.addNode(0, 0)
		for (let i = 1; i < n; i++) g.addLink(i - 1, i, Link.Depends)
		const back = g.addLink(n - 1, 0, Link.Depends)
		expect(topology(g).cyclic[back]).toBe(1)
	})
})

describe("doc", () => {
	it("round-trips a graph, keeping ids, text and flags", () => {
		const g = new Graph()
		load(g, generate("clusters", 1))
		g.title[3] = "Title"
		g.icon[3] = "emoji:🧠"
		g.note[5] = "# Note"
		g.flags[3] |= F.UserColor
		const d = toDoc(g, { x: 1, y: 2, z: 1.5 })
		const h = new Graph()
		load(h, parseDoc(JSON.parse(JSON.stringify(d))) as never)
		expect(toDoc(h, { x: 1, y: 2, z: 1.5 })).toEqual(d)
		expect(d.nodes[3]).toEqual([
			3,
			expect.any(Number),
			expect.any(Number),
			expect.any(Number),
			6,
			"Title",
			"emoji:🧠",
		])
	})
	it("renumbers crafted sparse ids, so no pass over the canvas runs long", () => {
		const d = parseDoc({
			v: 1,
			nodes: [
				[39_999, 0, 0, 0, 0],
				[7, 50, 0, 0, 0],
			],
			links: [[7, 39_999, 0]],
		})
		const g = new Graph()
		load(g, d as never)
		expect([g.nodeEnd, g.linkCount]).toEqual([2, 1])
		const dense = {
			v: 1,
			nodes: [
				[0, 0, 0, 0, 0],
				[60, 0, 0, 0, 0],
			],
			links: [],
		}
		expect(parseDoc(dense)?.nodes.map((n) => n[0])).toEqual([0, 60]) // a doc saved here keeps its ids
	})
	it("keeps only what this app stores: known flags, one link per pair", () => {
		const d = parseDoc({
			v: 1,
			nodes: [
				[0, 0, 0, 0, 255],
				[1, 9, 0, 0, 0],
			],
			links: [
				[0, 1, 0],
				[1, 0, 2],
				[0, 1, 1],
			],
		})
		expect([d?.nodes[0][4], d?.links]).toEqual([F.UserColor | F.Linked, [[0, 1, 0]]])
	})
	it("rejects malformed or hostile input", () => {
		const ok = { v: 1, nodes: [[0, 0, 0, 0, 0]], links: [] }
		expect(parseDoc(ok)).not.toBeNull()
		for (const bad of [
			null,
			"x",
			{ ...ok, v: 2 },
			{ ...ok, nodes: [[0, Number.NaN, 0, 0, 0]] },
			{ ...ok, nodes: [[0, 0, 0, 99, 0]] },
			{ ...ok, nodes: [[-1, 0, 0, 0, 0]] },
			{ ...ok, nodes: [[0, 0, 0, 0, 0, 7]] },
			{ ...ok, nodes: [[0, 0, 0, 0, 0, "x".repeat(201)]] },
			{
				...ok,
				nodes: [
					[0, 0, 0, 0, 0],
					[0, 1, 1, 0, 0],
				],
			},
			{ ...ok, links: [[0, 1, 0]] },
			{ ...ok, links: [[0, 0, 0]] },
			{ ...ok, view: { x: 0, y: 0, z: 0 } },
		])
			expect(parseDoc(bad)).toBeNull()
	})
})

describe("history", () => {
	it("undoes and redoes", () => {
		const h = new History()
		const d = (n: number) => ({ v: 1 as const, nodes: [], links: [], view: { x: n, y: 0, z: 1 } })
		h.push(d(0))
		h.push(d(1))
		expect(h.undo(d(2))?.view?.x).toBe(1)
		expect(h.undo(d(1))?.view?.x).toBe(0)
		expect(h.canUndo).toBe(false)
		expect(h.redo(d(0))?.view?.x).toBe(1)
		h.push(d(5))
		expect(h.canRedo).toBe(false)
	})
	it("keeps the last 500 steps", () => {
		const h = new History()
		const d = (n: number) => ({ v: 1 as const, nodes: [], links: [], view: { x: n, y: 0, z: 1 } })
		for (let i = 0; i < 600; i++) h.push(d(i))
		let last: number | undefined
		let n = 0
		for (let u = h.undo(d(600)); u; u = h.undo(d(0))) {
			last = u.view?.x
			n++
		}
		expect([n, last]).toEqual([500, 100])
	})
	it("keeps fewer steps of a big canvas", () => {
		const h = new History()
		const big = { v: 1 as const, nodes: Array(50_000).fill([0, 0, 0, 0, 0]), links: [] }
		for (let i = 0; i < 20; i++) h.push(big)
		let n = 0
		while (h.undo(big)) n++
		expect(n).toBe(5)
	})
})
