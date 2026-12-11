import { describe, expect, it } from "vitest"
import { config } from "../src/core/config"
import { load } from "../src/core/doc"
import { F, Graph, Link } from "../src/core/graph"
import { Simulation, STEP } from "../src/core/physics"
import { generate, rng } from "./gen"
import { metrics } from "./metrics"

/** Seconds until the frame loop would put the layout to sleep: it asks after each frame (two steps). */
const settleTime = (s: Simulation) => {
	for (let k = 1; k <= 120 * 25; k++) {
		s.step(STEP)
		if (k % 2 === 0 && s.settled()) return k * STEP
	}
	return Number.POSITIVE_INFINITY
}

function sim(name: string, seed: number, steps: number) {
	const g = new Graph()
	load(g, generate(name, seed))
	const s = new Simulation(g)
	let speed = 0
	for (let i = 0; i < steps; i++) speed = s.step(STEP)
	return { g, s, speed, ...metrics(g) }
}

/** Measured averages (seeds 4-7) were: tree 0.8, clusters 15, smallworld 32, dense 207, grid 0, big 789. */
describe("untangling", () => {
	const cases: [string, number, number][] = [
		["tree", 4, 3600],
		["clusters", 30, 3600],
		["smallworld", 55, 3600],
		["dense", 260, 3600],
		["grid", 3, 3600],
	]
	for (const [name, maxCrossings, steps] of cases)
		it(`${name}: few crossings, no overlaps, nearly still after cooling`, () => {
			for (const seed of [4, 5]) {
				const r = sim(name, seed, steps)
				expect(r.crossings).toBeLessThanOrEqual(maxCrossings)
				expect(r.overlap).toBeLessThanOrEqual(1)
				expect(r.speed).toBeLessThan(10)
			}
		})
	it("big: 600 nodes untangle far better than random", () => {
		const r = sim("big", 4, 3600)
		expect(r.crossings).toBeLessThan(1000)
		expect(r.overlap).toBeLessThanOrEqual(3)
		expect(r.speed).toBeLessThan(150)
		expect(r.s.exhausted).toBe(true)
	})
})

/** Hub with three spokes, settled. */
function star(type: Link = Link.Group) {
	const g = new Graph()
	const hub = g.addNode(0, 0)
	for (const [x, y] of [
		[-90, 0],
		[90, 0],
		[0, 90],
	]) {
		const i = g.addNode(x, y)
		g.addLink(hub, i, type)
	}
	const s = new Simulation(g)
	for (let i = 0; i < 600; i++) s.step(STEP)
	return { g, s, hub }
}

/** Moves the pinned node by (dx, dy) over `seconds`, with the pointer at `yank` times tearing speed. */
function drag(g: Graph, s: Simulation, i: number, dx: number, dy: number, seconds: number, yank: number) {
	s.yank = yank
	g.flags[i] |= F.Pinned
	const n = Math.round(seconds / STEP)
	for (let k = 0; k < n; k++) {
		g.x[i] += dx / n
		g.y[i] += dy / n
		s.step(STEP)
	}
	g.flags[i] &= ~F.Pinned
	s.yank = 0
}

describe("dragging", () => {
	it("a slow drag pulls linked nodes along", () => {
		const { g, s, hub } = star()
		drag(g, s, hub, 400, 0, 2, 0.1)
		expect(g.linkCount).toBe(3)
		for (let e = 0; e < g.linkEnd; e++) expect(Math.abs(g.x[g.b[e]] - g.x[hub])).toBeLessThan(250)
	})
	it("a fast yank tears links, and reports each tear", () => {
		const { g, s, hub } = star()
		const torn: number[] = []
		s.onTear = (e) => torn.push(e)
		drag(g, s, hub, -900, 400, 0.3, 1.1)
		expect(g.linkCount).toBe(0)
		expect(torn).toHaveLength(3)
	})
	for (const [name, t] of Object.entries(Link))
		it(`${name}: a long drag just under tearing speed keeps the link; a yank ${t === Link.Opposes ? "too" : "tears it"}`, () => {
			for (const yank of [0.95, 1.05]) {
				const { g, s } = star(t)
				drag(g, s, 1, -1500, 0, 1.5, yank)
				expect(g.linkCount).toBe(yank > 1 && t !== Link.Opposes ? 2 : 3)
			}
		})
	it("a tear shrinks the shared node before its next spring in the same step", () => {
		const g = new Graph()
		const hub = g.addNode(0, 0)
		const pulled = g.addNode(0, 100)
		const survivor = g.addNode(85, 0)
		const torn = g.addLink(hub, pulled)
		g.addLink(hub, survivor)
		g.flags[hub] |= F.Pinned
		g.flags[pulled] |= F.Held
		g.flags[survivor] |= F.Held
		const s = new Simulation(
			g,
			config({
				rest: 0,
				spring: 120,
				groupK: 1,
				damping: 0,
				repel: 0,
				freeLink: 0,
				linkLink: 0,
				cohesion: 0,
			}),
		)
		s.step(STEP) // measure the initial stretch before yanking
		expect(g.radius(hub)).toBe(30)
		s.yank = 2
		g.y[pulled] = 400
		s.step(STEP)
		s.step(STEP)
		expect(g.linkAlive[torn]).toBe(1)
		g.flags[survivor] &= ~F.Held
		s.step(STEP)
		expect(g.linkAlive[torn]).toBe(0)
		expect(g.radius(hub)).toBe(26)
		// Rest length is now 26 + 26 + 18 = 70. At 85 px there is no contact force.
		expect(g.vx[survivor]).toBeCloseTo(-15)
	})
	it("pushing toward linked nodes at speed tears nothing", () => {
		const { g, s } = star()
		drag(g, s, 1, 60, 0, 0.05, 3)
		expect(g.linkCount).toBe(3)
	})
	it("links inside the dragged set never tear", () => {
		const { g, s } = star()
		for (let i = 0; i < g.nodeEnd; i++) g.flags[i] |= F.Pinned
		for (let k = 0; k < 20; k++) {
			for (let i = 0; i < g.nodeEnd; i++) g.x[i] += i === 0 ? 300 : 0
			s.step(STEP)
		}
		expect(g.linkCount).toBe(3)
	})
})

describe("forces", () => {
	it("linked nodes dropped on one exact line still spread apart", () => {
		for (const vertical of [false, true]) {
			const g = new Graph()
			const hub = g.addNode(0, 0)
			for (const d of [90, 92, 95]) g.addLink(g.addNode(vertical ? 0 : d, vertical ? d : 0), hub)
			const s = new Simulation(g)
			for (let k = 0; k < 1500; k++) s.step(STEP)
			expect(metrics(g).overlap).toBe(0)
		}
	})

	it("linked nodes with long titles come to rest quickly", () => {
		for (const title of ["", "Short title", "A long title that fills its circle"]) {
			const g = new Graph()
			const a = g.addNode(-60, 7)
			const b = g.addNode(60, -7)
			g.title[a] = g.title[b] = title
			g.addLink(a, b)
			expect(settleTime(new Simulation(g))).toBeLessThan(6)
		}
	})

	it("a dragged node let go rests where it was dropped", () => {
		const g = new Graph()
		const a = g.addNode(0, 0)
		g.addLink(a, g.addNode(100, 0))
		const s = new Simulation(g)
		g.flags[a] |= F.Pinned
		g.x[a] = -400 // held far out: its link pulls on it all the while
		for (let k = 0; k < 120; k++) s.step(STEP)
		g.flags[a] &= ~F.Pinned
		s.plant([a])
		for (let k = 0; k < 100; k++) s.step(STEP)
		expect(g.x[a]).toBe(-400) // while its neighbour comes to it
		for (let k = 0; k < 600; k++) s.step(STEP)
		expect(g.flags[a] & F.Held).toBe(0)
	})

	it("a step costs in proportion to the canvas, not its square", () => {
		const time = (n: number) => {
			const g = new Graph()
			const side = Math.ceil(Math.sqrt(n))
			for (let i = 0; i < n; i++) g.addNode((i % side) * 110, Math.floor(i / side) * 110)
			for (let i = 1; i < n; i++) if (i % side) g.addLink(i - 1, i)
			const s = new Simulation(g)
			for (let k = 0; k < 10; k++) s.step(STEP) // warm up
			const t = performance.now()
			for (let k = 0; k < 20; k++) s.step(STEP)
			return performance.now() - t
		}
		time(500) // warm up the code itself
		expect(time(4000) / time(1000)).toBeLessThan(8) // 4 if linear, 16 if quadratic
	})

	it("a crafted canvas of nodes stacked on one spot steps in bounded time", () => {
		const g = new Graph()
		for (let i = 0; i < 10_000; i++) g.addNode(0, 0)
		for (let i = 1; i < 10_000; i++) g.addLink(i - 1, i)
		const s = new Simulation(g)
		const t = performance.now()
		s.step(STEP)
		expect(performance.now() - t).toBeLessThan(1000) // seconds per step without the crowd cap
	})

	it("unlinked nodes never move", () => {
		const g = new Graph()
		g.addNode(0, 0)
		g.addNode(10, 0)
		const s = new Simulation(g)
		for (let i = 0; i < 100; i++) expect(s.step(STEP)).toBe(0)
		expect([g.x[0], g.x[1]]).toEqual([0, 10])
	})
	it("a dragged unlinked node exerts no force on linked ones", () => {
		const g = new Graph()
		const a = g.addNode(-48, 0)
		const b = g.addNode(48, 0)
		g.addLink(a, b)
		const s = new Simulation(g)
		for (let i = 0; i < 600; i++) s.step(STEP)
		const before = [g.x[a], g.y[a], g.x[b], g.y[b]]
		const free = g.addNode(0, 4)
		g.flags[free] |= F.Pinned
		for (let i = 0; i < 120; i++) s.step(STEP)
		expect([g.x[a], g.y[a], g.x[b], g.y[b]].map((v, k) => Math.abs(v - before[k]))).toEqual(
			expect.arrayContaining([expect.any(Number)]),
		)
		for (const [v, k] of [g.x[a], g.y[a], g.x[b], g.y[b]].map((v, k) => [v, k]))
			expect(Math.abs(v - before[k])).toBeLessThan(0.5)
	})
	it("a link lying on an unlinked node moves off it", () => {
		const g = new Graph()
		const a = g.addNode(-130, 0)
		const b = g.addNode(130, 0)
		const c = g.addNode(0, 0)
		g.addLink(a, b, Link.Loose)
		const s = new Simulation(g)
		for (let i = 0; i < 1200; i++) s.step(STEP)
		expect(Math.abs(g.y[a])).toBeGreaterThan(50)
		expect([g.x[c], g.y[c]]).toEqual([0, 0])
	})
	it("link types settle at increasing distances", () => {
		const dist = (t: Link) => {
			const g = new Graph()
			g.addLink(g.addNode(0, 0), g.addNode(200, 0), t)
			const s = new Simulation(g)
			for (let i = 0; i < 2400; i++) s.step(STEP)
			return Math.hypot(g.x[1] - g.x[0], g.y[1] - g.y[0])
		}
		const d = [Link.Group, Link.Depends, Link.Loose].map(dist)
		expect(d[0]).toBeLessThan(d[1])
		expect(d[1]).toBeLessThan(d[2])
		// opposes only pushes: starting far apart, it stays put
		expect(dist(Link.Opposes)).toBeGreaterThan(199)
	})
})

describe("locality", () => {
	it("a nudge on a settled big canvas moves what is near it, not the rest", () => {
		const { g, s } = sim("big", 4, 3600)
		expect(s.exhausted).toBe(true)
		const x0 = Float64Array.from(g.x)
		const y0 = Float64Array.from(g.y)
		let leaf = 0
		for (let i = 0; i < g.nodeEnd; i++) if (g.degree[i] === 1) leaf = i
		g.x[leaf] += 50
		s.plant([leaf])
		s.stir([leaf])
		for (let k = 0; k < 1200; k++) s.step(STEP)
		let moved = 0
		for (let i = 0; i < g.nodeEnd; i++)
			if (i !== leaf && Math.hypot(g.x[i] - x0[i], g.y[i] - y0[i]) > 20) moved++
		expect(moved).toBeLessThan(15) // of 600
	})
})

describe("locality, further", () => {
	const chain = (n: number) => {
		const g = new Graph()
		for (let i = 0; i < n; i++) {
			g.addNode(i * 110, 0)
			if (i) g.addLink(i - 1, i, Link.Group)
		}
		const s = new Simulation(g)
		for (let k = 0; k < 2400; k++) s.step(STEP)
		s.freeze() // settled and asleep
		return { g, s }
	}
	it("a far drag pulls the whole chain along, and the drop stays where it was dropped", () => {
		const { g, s } = chain(10)
		const end = 0
		g.flags[end] |= F.Pinned
		const [tx, ty] = [g.x[end] - 300, g.y[end] - 1500]
		const [x0, y0] = [g.x[end], g.y[end]]
		for (let k = 1; k <= 600; k++) {
			g.x[end] = x0 + ((tx - x0) * k) / 600
			g.y[end] = y0 + ((ty - y0) * k) / 600
			s.stir([end]) // as the frame loop does while dragging
			s.step(STEP)
		}
		g.flags[end] &= ~F.Pinned
		s.plant([end])
		for (let k = 0; k < 600; k++) s.step(STEP)
		// the chain catching up tugs it a little (as much with the whole canvas warm: 290 px here)
		expect(Math.hypot(g.x[end] - tx, g.y[end] - ty)).toBeLessThan(200)
		for (let i = 1; i < 10; i++) {
			const d = Math.hypot(g.x[i] - g.x[i - 1], g.y[i] - g.y[i - 1])
			expect(d).toBeLessThan(220) // no link left stretched: the far end came along
		}
	})
	it("a node placed on a frozen layout right after loading still makes room", () => {
		const g = new Graph()
		g.addNode(0, 0)
		g.addNode(120, 0)
		g.addLink(0, 1, Link.Group)
		const s = new Simulation(g)
		s.freeze() // loaded, never stepped
		const n = g.addNode(5, 5)
		s.stir([n])
		for (let k = 0; k < 600; k++) s.step(STEP)
		expect(Math.hypot(g.x[0] - g.x[n], g.y[0] - g.y[n])).toBeGreaterThan(40)
	})
})

describe("room for titled circles", () => {
	it("a hub's many titled leaves sit around it without overlapping", () => {
		for (const seed of [1, 2]) {
			const r = rng(seed)
			const g = new Graph()
			const hub = g.addNode(0, 0)
			for (let k = 0; k < 17; k++) {
				const i = g.addNode((r() - 0.5) * 400, (r() - 0.5) * 400)
				g.title[i] = `Neighbour ${k} of a busy hub`
				g.addLink(hub, i, Link.Group)
			}
			const s = new Simulation(g)
			for (let k = 0; k < 3600; k++) s.step(STEP)
			expect(metrics(g).overlap).toBe(0)
		}
	})
	it("a titled circle does not cover its neighbour", () => {
		const g = new Graph()
		const a = g.addNode(0, 0)
		g.title[a] = "A long title in a group"
		const b = g.addNode(60, -40)
		const c = g.addNode(-20, 200)
		g.title[c] = "A dependency with a long title"
		g.addLink(a, b, Link.Group)
		g.addLink(a, c, Link.Depends)
		const s = new Simulation(g)
		for (let k = 0; k < 2400; k++) s.step(STEP)
		expect(metrics(g).overlap).toBe(0)
	})
})

describe("stability", () => {
	const settled = (g: Graph) => {
		const s = new Simulation(g)
		for (let k = 0; k < 3600; k++) s.step(STEP)
		for (let i = 0; i < g.nodeEnd; i++) expect(Number.isFinite(g.x[i]) && Number.isFinite(g.y[i])).toBe(true)
		let close = 0
		for (let i = 0; i < g.nodeEnd; i++)
			for (let j = i + 1; j < g.nodeEnd; j++) if (Math.hypot(g.x[i] - g.x[j], g.y[i] - g.y[j]) < 40) close++
		return close
	}
	it("200 nodes stacked on one point spread out without blowing up", () => {
		const g = new Graph()
		for (let i = 0; i < 200; i++) {
			g.addNode(0, 0)
			if (i) g.addLink(i - 1, i, Link.Group)
		}
		expect(settled(g)).toBe(0)
	})
	it("a hub of 300 spreads them around it, no farther than needed", () => {
		const g = new Graph()
		const hub = g.addNode(0, 0)
		for (let i = 0; i < 300; i++) g.addLink(hub, g.addNode(Math.cos(i) * 50, Math.sin(i) * 50), Link.Group)
		expect(settled(g)).toBe(0)
		let far = 0
		for (let i = 1; i <= 300; i++) far = Math.max(far, Math.hypot(g.x[i], g.y[i]))
		expect(far).toBeLessThan((300 * 36) / Math.PI) // no farther than one ring of them needs
	})
})

describe("thawing", () => {
	it("adding a distant frozen chain does not change a local pull or its neighbouring link forces", () => {
		function pull(distant: number) {
			const g = new Graph()
			for (const [x, y] of [
				[0, 0],
				[120, 10],
				[250, 20],
				[90, 60],
				[190, 65],
			])
				g.addNode(x, y)
			for (let i = 0; i <= distant; i++) {
				const j = g.addNode(20000 + i * 120, 5000)
				if (i) g.addLink(j - 1, j)
			}
			g.addLink(0, 1, Link.Loose)
			g.addLink(1, 2, Link.Loose)
			g.addLink(3, 4, Link.Loose) // frozen, but its midpoint still repels the moving links
			const s = new Simulation(g)
			s.freeze()
			s.thaw([0])
			s.step(STEP)
			g.x[0] -= 480 // past resting stretch: 1 thaws and its other link acts this step
			for (let i = 0; i < 80; i++) s.step(STEP)
			expect(g.x[1]).not.toBe(120)
			return [g.x.slice(0, 5), g.y.slice(0, 5)]
		}
		expect(pull(543)).toEqual(pull(0))
	})

	it("a link loaded long thaws nothing: only a pull beyond how it was found does", () => {
		const g = new Graph()
		const xs = [0, 100, 200, 1400, 1500]
		for (const x of xs) g.addNode(x, 0)
		for (let i = 1; i < xs.length; i++) g.addLink(i - 1, i, Link.Group)
		const s = new Simulation(g)
		s.freeze() // loaded so: the link 2–3 long, as it was left
		s.stir([0]) // warms 0, 1, 2
		// a quarter second: the warm end has not reached it, so nothing but a thaw could move it
		for (let k = 0; k < 30; k++) s.step(STEP)
		expect(g.x[3]).toBe(1400)
		expect(g.x[4]).toBe(1500)
	})
})

describe("settling", () => {
	it("comes to rest once nothing moves, measured from the last stir", () => {
		const g = new Graph()
		const a = g.addNode(0, 0)
		const b = g.addNode(400, 0)
		g.addLink(a, b, Link.Group)
		const s = new Simulation(g)
		s.stir()
		const t = settleTime(s)
		expect(t).toBeGreaterThan(0.5)
		expect(t).toBeLessThan(8)
		// a stir starts afresh: what moved before it does not count, and a stir that moves nothing sleeps soon
		s.stir([a])
		expect(s.settled()).toBe(false)
		expect(settleTime(s)).toBeLessThan(0.6)
	})

	it("a change made just before the layout would sleep still plays out", () => {
		const g = new Graph()
		const a = g.addNode(0, 0)
		const b = g.addNode(300, 0)
		const e = g.addLink(a, b, Link.Group)
		const s = new Simulation(g)
		s.stir()
		// to the frame the layout would sleep in
		for (;;) {
			s.step(STEP)
			s.step(STEP)
			if (s.settled()) break
		}
		const d0 = Math.hypot(g.x[b] - g.x[a], g.y[b] - g.y[a])
		g.type[e] = Link.Loose // longer rest: a gentle push, slow to start
		s.stir([a, b])
		settleTime(s)
		expect(Math.hypot(g.x[b] - g.x[a], g.y[b] - g.y[a])).toBeGreaterThan(d0 + 40)
	})
})
