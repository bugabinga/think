import { assert, describe, expect, it } from "vitest"
import { type Doc, LIMITS, load, type NodeRec, parseDoc, toDoc } from "../src/core/doc"
import { gap, toNode } from "../src/core/geometry"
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
	it("adds capped growth from every incident relation to the current content radius", () => {
		const g = new Graph()
		const hub = g.addNode(0, 0)
		g.title[hub] = "Ten chars!"
		expect(g.radius(hub)).toBe(52)
		const first = g.addLink(hub, g.addNode(0, 0), Link.Group)
		expect(g.radius(hub)).toBe(52)
		g.addLink(g.addNode(0, 0), hub, Link.Depends)
		expect(g.radius(hub)).toBe(56)
		g.addLink(hub, g.addNode(0, 0), Link.Loose)
		expect(g.radius(hub)).toBeCloseTo(58.33985)
		const last = g.addLink(g.addNode(0, 0), hub, Link.Opposes)
		expect(g.radius(hub)).toBe(60)
		g.flip(first)
		g.setType(last, Link.Depends)
		expect(g.radius(hub)).toBe(60)
		for (let i = 4; i < 16; i++) g.addLink(hub, g.addNode(0, 0))
		expect(g.radius(hub)).toBe(68)
		g.addLink(hub, g.addNode(0, 0))
		g.title[hub] = "A title longer than the content radius cap"
		expect(g.radius(hub)).toBe(92)
		g.icon[hub] = "emoji:🧠"
		expect(g.radius(hub)).toBe(42)
		g.removeNodes([hub])
		expect(g.addNode(0, 0)).toBe(hub)
		expect(g.radius(hub)).toBe(26)
	})
	it("updates bounds and outline distances immediately as connectivity changes", () => {
		const g = new Graph()
		const a = g.addNode(10, 20)
		const b = g.addNode(100, 20)
		g.addLink(a, b)
		const e = g.addLink(a, g.addNode(0, 100), Link.Opposes)
		expect(g.bounds([a])).toEqual([-20, -10, 40, 50])
		expect(toNode(g, a, 38, 20)).toBe(-2)
		expect(gap(g, a, b)).toBe(34)
		g.removeLink(e)
		expect(g.bounds([a])).toEqual([-16, -6, 36, 46])
		expect(toNode(g, a, 38, 20)).toBe(2)
		expect(gap(g, a, b)).toBe(38)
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
	it("fits imported out-of-range slots around native ids, rejecting excessive ranges", () => {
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
		expect([g.nodeEnd, g.linkBetween(7, 0)]).toEqual([8, 0])
		expect(parseDoc({ v: 1, nodes: [[40_000, 0, 0, 0, 0]], links: [] })).toBeNull()
	})
	it("preserves surviving slots and link direction after a large deletion", () => {
		const g = new Graph()
		const ids = Array.from({ length: LIMITS.nodes }, () => g.addNode(0, 0))
		g.addLink(ids[ids.length - 1], ids[0], Link.Depends)
		g.removeNodes(ids.slice(1, -1))
		const saved = toDoc(g)
		const parsed = parseDoc(saved)
		assert(parsed)
		load(g, parsed)
		expect(toDoc(g)).toEqual(saved)
	})
	it("accepts the last palette colour and relation, rejects the first unsupported values", () => {
		const doc = (color: number, type: number) => ({
			v: 1,
			nodes: [
				[0, 0, 0, color, 0],
				[1, 0, 0, 0, 0],
			],
			links: [[0, 1, type]],
		})
		expect(parseDoc(doc(7, Link.Opposes))).toEqual(doc(7, Link.Opposes))
		expect(parseDoc(doc(8, Link.Group))).toBeNull()
		expect(parseDoc(doc(0, Link.Opposes + 1))).toBeNull()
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
		h.push(d(1)) // a drag starts, then Escape cancels it
		expect(h.canRedo).toBe(false)
		expect(h.drop()).toEqual(d(1))
		expect(h.redo(d(1))).toEqual(d(2))
		expect(h.undo(d(2))).toEqual(d(1))
		h.push(d(1)) // a completed edit really does fork history
		expect(h.undo(d(3))).toEqual(d(1))
		expect(h.redo(d(1))).toEqual(d(3))
		expect(h.canRedo).toBe(false)
	})
	it("returns every state in both directions beyond the former depth and node budgets", () => {
		const h = new History()
		const nodes = Array.from({ length: 512 }, (_, id): NodeRec => [id, 0, 0, 0, 0])
		const state = (n: number): Doc => {
			const rows = nodes.slice()
			rows[256] = [256, n, 0, 0, 0]
			return { v: 1, nodes: rows, links: [] }
		}
		let current = state(0)
		for (let n = 1; n <= 600; n++) {
			h.push(current)
			current = state(n)
		}
		for (let n = 599; n >= 0; n--) {
			const previous = h.undo(current)
			assert(previous)
			current = previous
			expect(current.nodes[256][1]).toBe(n)
		}
		expect(h.canUndo).toBe(false)
		for (let n = 1; n <= 600; n++) {
			const next = h.redo(current)
			assert(next)
			current = next
			expect(current.nodes[256][1]).toBe(n)
		}
		expect(h.canRedo).toBe(false)
	})
})
