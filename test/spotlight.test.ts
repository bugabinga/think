import { afterEach, expect, test, vi } from "vitest"
import { App } from "../src/app"
import { Graph, Link } from "../src/core/graph"
import { Spotlight } from "../src/core/spotlight"

afterEach(() => vi.unstubAllGlobals())

test("one and two hops walk either direction and light only relations between reached nodes", () => {
	const g = new Graph()
	const [a, b, c, d, e] = Array.from({ length: 5 }, () => g.addNode(0, 0))
	const ba = g.addLink(b, a, Link.Depends)
	const ac = g.addLink(a, c, Link.Group)
	const bc = g.addLink(b, c, Link.Opposes)
	const bd = g.addLink(b, d, Link.Loose)
	g.addLink(d, e)
	const spotlight = new Spotlight(g)
	const selected = new Set([a])

	expect(spotlight.membership(selected)).toBeUndefined()
	spotlight.cycle()
	expect(spotlight.depth).toBe(1)
	expect(spotlight.membership(selected)).toEqual({ nodes: new Set([a, b, c]), links: new Set([ba, ac, bc]) })
	spotlight.cycle()
	expect(spotlight.depth).toBe(2)
	expect(spotlight.membership(selected)).toEqual({
		nodes: new Set([a, b, c, d]),
		links: new Set([ba, ac, bc, bd]),
	})
	spotlight.cycle()
	expect(spotlight.depth).toBe(0)
	expect(spotlight.membership(selected)).toBeUndefined()
})

test("stable seeds reuse membership; topology changes and seed replacement refresh it", () => {
	const g = new Graph()
	const [a, b, c, d] = Array.from({ length: 4 }, () => g.addNode(0, 0))
	const ab = g.addLink(a, b)
	const cd = g.addLink(c, d)
	const spotlight = new Spotlight(g)
	const selected = new Set([a])
	spotlight.cycle()
	const first = spotlight.membership(selected)
	g.x[b] = 100
	expect(spotlight.membership(selected)).toBe(first)

	g.removeLink(ab)
	const ac = g.addLink(a, c)
	expect(spotlight.membership(selected)).toEqual({ nodes: new Set([a, c]), links: new Set([ac]) })
	selected.clear()
	selected.add(d)
	expect(spotlight.membership(selected)).toEqual({ nodes: new Set([c, d]), links: new Set([cd]) })
	selected.add(b)
	spotlight.selectionChanged()
	expect(spotlight.membership(selected)).toEqual({ nodes: new Set([b, c, d]), links: new Set([cd]) })
	g.removeNodes([b]) // isolated node removal does not bump Graph.topology
	expect(spotlight.membership(selected)?.nodes).toEqual(new Set([c, d]))
	spotlight.clear()
	expect(spotlight.depth).toBe(0)
	expect(spotlight.membership(selected)).toBeUndefined()
})

test("canvas receives readable focused links and labels, faint context, and normal hover feedback", async () => {
	const lineAlpha = new Map<number, number>()
	const nodeAlpha = new Map<number, number>()
	const labels = new Set<string>()
	let tx = 0
	let segments: number[] = []
	const noop = () => {}
	const ctx = {
		globalAlpha: 1,
		createLinearGradient: () => ({ addColorStop: noop }),
		setTransform: (_a: number, _b: number, _c: number, _d: number, x: number) => {
			tx = x
		},
		clearRect: noop,
		beginPath: () => {
			segments = []
		},
		rect: noop,
		roundRect: noop,
		arc: noop,
		fill() {
			if (tx !== 0) nodeAlpha.set(tx, this.globalAlpha)
		},
		moveTo: (x: number) => {
			segments.push(x)
		},
		lineTo: noop,
		stroke() {
			for (const x of segments) lineAlpha.set(x, this.globalAlpha)
		},
		setLineDash: noop,
		measureText: (s: string) => ({ width: s.length * 5 }),
		strokeText: noop,
		fillText: (s: string) => {
			labels.add(s)
		},
	}
	const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
	vi.stubGlobal("document", { createElement: () => canvas })
	vi.stubGlobal("matchMedia", () => ({ matches: true }))
	const { Renderer } = await import("../src/view/render")
	const { palette } = await import("../src/view/theme")
	const app = new App({ cloud: 0 })
	const spotlight = app.spotlight
	const r = new Renderer(canvas, app, palette())
	r.w = 800
	r.h = 480
	const [a, b, c, d] = [-330, -140, 50, 230].map((x) => app.g.addNode(x, 0))
	for (const [i, title] of ["seed", "near", "two hops", "background"].entries()) app.g.title[i] = title
	for (const [from, to, title] of [
		[a, b, "within"],
		[b, c, "boundary"],
		[c, d, "outside"],
	] as const) {
		app.g.linkLabels.set(app.g.addLink(from, to), title)
	}
	app.select([a])
	const draw = () => {
		lineAlpha.clear()
		nodeAlpha.clear()
		labels.clear()
		r.draw(0)
	}

	spotlight.cycle()
	draw()
	expect(labels).toEqual(new Set(["seed", "near", "within"]))
	expect(lineAlpha.get(-330)).toBe(1)
	expect(lineAlpha.get(-140)).toBeLessThan(0.5)
	expect(nodeAlpha.get(260)).toBe(1)
	expect(nodeAlpha.get(450)).toBeLessThan(0.5)

	spotlight.cycle()
	draw()
	expect(labels).toEqual(new Set(["seed", "near", "two hops", "within", "boundary"]))
	app.hoverNode = d
	app.hoverLink = app.g.linkBetween(c, d)
	draw()
	expect(labels.has("background")).toBe(true)
	expect(labels.has("outside")).toBe(true)
	expect(lineAlpha.get(50)).toBe(1)

	app.select([a], [app.hoverLink])
	app.hoverNode = app.hoverLink = -1
	draw()
	expect(nodeAlpha.get(630)).toBe(1)
	app.select([a])
	expect(spotlight.depth).toBe(0)
	draw()
	expect(labels).toEqual(new Set(["seed", "near", "two hops", "background", "within", "boundary", "outside"]))
	expect(lineAlpha.get(50)).toBe(1)
	expect(nodeAlpha.get(630)).toBe(1)
})
