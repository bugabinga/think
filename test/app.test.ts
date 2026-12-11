import { describe, expect, it } from "vitest"
import { App } from "../src/app"
import { type Doc, LIMITS, parseDoc, toDoc } from "../src/core/doc"
import { F, Link } from "../src/core/graph"
import { generate } from "./gen"

const app = () => new App()
let big: Doc | undefined
/** A 600-node canvas, settled once for every test that needs one, loaded as it was left. */
function settledBig() {
	if (!big) {
		const a = app()
		a.replace(generate("big", 4))
		a.wake()
		for (let k = 0; k < 3000; k++) a.sim.step(1 / 120)
		big = a.doc()
	}
	const a = app()
	a.replace(structuredClone(big))
	return a
}

describe("app", () => {
	it("placement selects the node; extending selection keeps it", () => {
		const a = app()
		const n = a.addNode(0, 0)
		const m = a.addNode(200, 0)
		expect([...a.selNodes]).toEqual([m])
		a.toggleNode(n)
		expect([...a.selNodes]).toEqual([m, n])
	})
	it("a hub holds while leaves dropped on one side of it find their places", () => {
		const a = app()
		const hub = a.addNode(0, 0)
		a.setTitle(hub, "Hub idea")
		const settle = () => {
			for (let f = 0; f < 60 * 25; f++) {
				a.sim.step(1 / 120)
				a.sim.step(1 / 120)
				if (a.sim.settled()) break
			}
			a.sim.unplant()
			a.sim.freeze()
		}
		settle()
		for (let k = 0; k < 14; k++) {
			const i = a.addNode(0, 20 * ((k % 3) - 1))
			a.setTitle(i, `Leaf number ${k}`)
			a.g.x[i] = a.g.x[hub] + a.g.radius(hub) + a.g.radius(i) + 8 // dropped just beside it, on the right
			a.sim.plant([i]) // as a drop does
			a.link([i], hub, false)
			settle()
		}
		expect(Math.hypot(a.g.x[hub], a.g.y[hub])).toBeLessThan(300) // the leaf held instead: 979
	})
	it("dropped onto a leaf, a node links to it and the hub beside it stays put", () => {
		const a = app()
		const hub = a.addNode(0, 0)
		const l0 = a.addNode(-200, 0)
		const l1 = a.addNode(200, 0)
		for (const [i, t] of [
			[hub, "Hub"],
			[l0, "Leaf 0"],
			[l1, "Leaf 1"],
		] as const)
			a.setTitle(i, t)
		a.link([l0], hub, false)
		a.link([l1], hub, false)
		const settle = () => {
			for (let f = 0; f < 60 * 25; f++) {
				a.sim.step(1 / 120)
				a.sim.step(1 / 120)
				if (a.sim.settled()) break
			}
			a.sim.unplant()
			a.sim.freeze()
		}
		settle()
		let moved = 0
		for (let k = 0; k < 6; k++) {
			const n = a.addNode(a.g.x[l0] - 15, a.g.y[l0] + 5) // overlapping it
			a.setTitle(n, `New ${k}`)
			a.sim.plant([n]) // as a drop does
			a.link([n], l0, false)
			const [hx, hy] = [a.g.x[hub], a.g.y[hub]]
			settle()
			moved = Math.max(moved, Math.hypot(a.g.x[hub] - hx, a.g.y[hub] - hy))
		}
		expect(moved).toBeLessThan(40) // held for 1 s only: 66
	})
	it("spaces around a name are dropped, as typed in the sheet", () => {
		const a = app()
		const n = a.addNode(0, 0)
		for (const t of [" ", " Id", " Idea ", " Idea x"]) a.setTitle(n, t)
		expect(a.g.title[n]).toBe("Idea x")
		a.setTitle(n, `${"a".repeat(LIMITS.title - 1)} b`) // cut at the limit: no space left at its end
		expect(a.g.title[n]).toBe("a".repeat(LIMITS.title - 1))
	})
	it("placement and each title edit undo separately", () => {
		const a = app()
		const n = a.addNode(0, 0)
		for (const t of ["I", "Id", "Idea"]) a.setTitle(n, t)
		a.select([n])
		a.setTitle(n, "Idea!")
		a.undo()
		expect(a.g.title[n]).toBe("Idea")
		a.undo()
		expect([a.g.nodeCount, a.g.title[n]]).toEqual([1, ""])
		a.undo()
		expect(a.g.nodeCount).toBe(0)
		expect(a.history.canUndo).toBe(false)
	})
	it("linking what is linked already records nothing", () => {
		const a = app()
		const n = a.addNode(0, 0)
		const m = a.addNode(200, 0)
		a.link([n], m)
		a.setColor(2)
		a.undo()
		const depth = a.history.depth
		a.link([n, m], m)
		expect([a.history.depth, a.history.canRedo, a.follow]).toEqual([depth, true, []])
	})
	it("what an undo brings back is selected: a delete undone can be deleted again", () => {
		const a = app()
		const n = a.addNode(0, 0)
		const m = a.addNode(300, 0)
		a.link([n], m)
		a.select([n, m])
		a.deleteSelection()
		a.undo()
		expect([...a.selNodes].sort()).toEqual([n, m].sort())
		a.deleteSelection()
		expect(a.g.nodeCount).toBe(0)
	})
	it("opening another document selects none of it, even where its ids are the old ones", () => {
		const a = app()
		for (let k = 0; k < 3; k++) a.setTitle(a.addNode(k * 200, 0), `old ${k}`)
		const b = app()
		for (let k = 0; k < 6; k++) b.setTitle(b.addNode(k * 200, 0), `new ${k}`)
		a.select([0, 1])
		a.open(toDoc(b.g))
		expect(a.selNodes.size).toBe(0)
		a.undo()
		expect(a.selNodes.size).toBe(0)
	})
	it("a canvas too big to read opens on its busiest node, legible", () => {
		const a = app()
		const hub = a.addNode(3000, 0)
		for (let k = 0; k < 3; k++) a.link([a.addNode(3000 + k * 150, 300)], hub)
		a.addNode(-3000, 0)
		a.showAll(400, 800, undefined, 0.6)
		expect([a.view.x, a.view.y, a.view.z]).toEqual([3000, 0, 0.6])
		a.showAll(400, 800) // or the whole, when that is legible enough
		expect(a.view.z).toBeLessThan(0.6)
		const empty = app() // nothing to show: the view stays
		empty.showAll(400, 800, undefined, 0.6)
		expect(empty.view).toEqual({ x: 0, y: 0, z: 1 })
	})
	it("choosing what is chosen already records nothing", () => {
		const a = app()
		const n = a.addNode(0, 0)
		a.setColor(2)
		const depth = a.history.depth
		a.setColor(2)
		a.setTitle(n, "")
		expect(a.history.depth).toBe(depth)
	})
	it("an icon or note set to what it is records nothing; a deleted link is hovered no more", () => {
		const a = app()
		const n = a.addNode(0, 0)
		const m = a.addNode(200, 0)
		const depth = a.history.depth
		a.setIcon(n, "")
		a.setNote(n, "")
		expect(a.history.depth).toBe(depth)
		a.link([n], m)
		a.hoverLink = a.g.linkBetween(n, m)
		a.select([n])
		a.deleteSelection()
		expect(a.hoverLink).toBe(-1)
	})
	it("a label follows its relation through flip, cut and undo, never a recycled slot", () => {
		const a = app()
		for (let i = 0; i < 3; i++) a.g.addNode(i, 0)
		const e = a.g.addLink(0, 1, Link.Depends)
		a.setLinkLabel(e, "reads")
		a.select([], [e])
		a.flip()
		expect(parseDoc(a.doc())?.links).toEqual([[1, 0, Link.Depends, "reads"]])
		a.commit()
		a.cut(e)
		expect(a.g.addLink(1, 2)).toBe(e)
		expect(a.doc().links).toEqual([[1, 2, Link.Group]])
		a.undo()
		expect(a.doc().links).toEqual([[1, 0, Link.Depends, "reads"]])
		a.undo()
		a.undo()
		expect(a.doc().links).toEqual([[0, 1, Link.Depends]])
	})

	it("history captures current node rows and current links after a slot is reused, retyped or flipped", () => {
		const a = app()
		for (let i = 0; i < 3; i++) a.g.addNode(i, 0)
		const e = a.g.addLink(0, 1)
		a.setNote(0, "first")
		a.g.x[0] = 12.5
		a.setTitle(0, "moved")
		a.g.removeLink(e)
		a.g.addLink(2, 0)
		a.setNote(0, "recycled")
		a.g.setType(e, Link.Depends)
		a.setTitle(0, "typed")
		a.g.flip(e)
		a.setNote(0, "flipped")
		const links = () => a.doc().links
		a.undo()
		expect(links()).toEqual([[0, 2, Link.Depends]])
		a.undo()
		expect(links()).toEqual([[2, 0, Link.Depends]])
		a.undo()
		expect(links()).toEqual([[2, 0, Link.Group]])
		a.undo()
		expect(links()).toEqual([[0, 1, Link.Group]])
		expect([a.g.x[0], a.g.note[0], a.g.title[0]]).toEqual([12.5, "first", ""])
	})
	it("load inputs, public documents and the oldest undo step own separate rows", () => {
		const a = app()
		const d: Doc = {
			v: 1,
			nodes: [
				[0, 0, 0, 0, 0],
				[1, 0, 0, 0, 0],
			],
			links: [[0, 1, Link.Group]],
		}
		a.base(d)
		d.links[0][2] = Link.Depends
		a.replace(d)
		a.setNote(0, "saved")
		d.links.length = 0
		a.doc().links[0][2] = Link.Loose
		a.setTitle(0, "second step")
		a.undo()
		expect(a.doc().links).toEqual([[0, 1, Link.Depends]])
		a.undo()
		a.undo()
		expect(a.doc().links).toEqual([[0, 1, Link.Group]])
		a.redo()
		expect(a.doc().links).toEqual([[0, 1, Link.Depends]])
	})
	it("a title edit after another tab's document arrives is its own step", () => {
		const a = app()
		const n = a.addNode(0, 0)
		a.replace(a.doc(), true)
		a.history.clear()
		a.setTitle(n, "Idea")
		a.undo()
		expect(a.g.title[n]).toBe("")
	})
	it("never makes a canvas bigger than a document may be", () => {
		const a = app()
		const n0 = a.addNode(0, 0)
		const n1 = a.addNode(100, 0)
		for (let i = 2; i < LIMITS.nodes; i++) a.g.addNode(i, 0)
		expect(a.addNode(0, 0)).toBe(-1)
		expect(a.g.nodeCount).toBe(LIMITS.nodes)
		for (let k = 2; a.g.linkCount < LIMITS.links; k++)
			for (let i = 0; i + k < LIMITS.nodes && a.g.linkCount < LIMITS.links; i++) a.g.addLink(i, i + k)
		a.link([n0], n1)
		expect(a.g.linkCount).toBe(LIMITS.links)
		expect(parseDoc(a.doc())).not.toBeNull()
	})
	it("linking follows the group; the user's own view move ends it", () => {
		const a = app()
		const n = a.addNode(0, 0)
		const m = a.addNode(5000, 0)
		a.link([n], m)
		expect([...a.follow].sort()).toEqual([n, m].sort())
		a.view.z = 0.1 // the pair fits on screen, but its right end is off it
		a.view.x = a.view.y = 0
		a.sim.sync()
		a.keepInView(800, 600)
		expect(a.view.x).toBeGreaterThan(0)
		a.view.x = 2500 // the whole pair in view: nothing to do
		a.keepInView(800, 600)
		expect(a.view.x).toBe(2500)
		a.moved()
		expect(a.follow).toEqual([])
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

describe("branch", () => {
	it("grows one idea from every selected idea, inheriting only from the last selected", () => {
		const a = app()
		const red = a.addNode(-150, 0)
		const blue = a.addNode(0, 0)
		a.setColor(5)
		a.select([red])
		a.setColor(2)
		const plain = a.addNode(-100, 100)
		const unrelated = a.addNode(200, 200)
		a.select([red, plain, blue])
		const before = a.doc()
		const depth = a.history.depth
		const n = a.branch()
		expect(a.doc().links).toEqual([
			[red, n, Link.Group],
			[plain, n, Link.Group],
			[blue, n, Link.Group],
		])
		expect([a.g.color[red], a.g.color[plain], a.g.color[blue], a.g.color[n]]).toEqual([2, 0, 5, 5])
		expect(a.g.flags[n] & (F.Linked | F.UserColor)).toBe(F.Linked)
		expect(a.g.degree[unrelated]).toBe(0)
		expect([...a.selNodes]).toEqual([n])
		expect(a.history.depth).toBe(depth + 1)
		const after = a.doc()
		a.select([unrelated])
		a.undo()
		expect(a.doc()).toEqual(before)
		expect([...a.selNodes]).toEqual([red, plain, blue])
		a.redo()
		expect(a.doc()).toEqual(after)
		expect([...a.selNodes]).toEqual([n])
		a.undo()
		expect([...a.selNodes]).toEqual([red, plain, blue])
	})

	it("branches repeatedly into a chain, finding nearby clearance even at the world edge", () => {
		const a = app()
		const root = a.addNode(LIMITS.coord, 0)
		a.setTitle(root, "A wide node at the edge")
		const blocker = a.addNode(LIMITS.coord - 130, 0)
		a.setTitle(blocker, "A wide node blocking the left")
		a.select([root])
		let parent = root
		for (let k = 0; k < 8; k++) {
			const n = a.branch()
			expect(n).toBeGreaterThanOrEqual(0)
			expect([...a.g.neighbours(n)]).toEqual([parent])
			expect(Math.hypot(a.g.x[n] - a.g.x[parent], a.g.y[n] - a.g.y[parent])).toBeLessThan(200)
			for (let i = 0; i < n; i++)
				expect(Math.hypot(a.g.x[n] - a.g.x[i], a.g.y[n] - a.g.y[i])).toBeGreaterThan(
					a.g.radius(i) + a.g.radius(n),
				)
			parent = n
		}
		expect(parseDoc(a.doc())).not.toBeNull()
		expect(a.g.linkCount).toBe(8)
	})

	it("keeps title coalescing on a rejected branch and gives a successful branch its own undo step", () => {
		const a = app()
		const n = a.addNode(0, 0)
		a.setTitle(n, "Id")
		a.dragging = true
		expect(a.branch()).toBe(-1)
		a.dragging = false
		a.setTitle(n, "Idea")
		expect(a.branch()).toBeGreaterThanOrEqual(0)
		a.undo()
		expect(a.g.title[n]).toBe("Idea")
		expect([...a.selNodes]).toEqual([n])
		a.undo()
		expect(a.g.title[n]).toBe("")
	})

	it("does not leak restored selection across canvases with matching ids", () => {
		const a = app()
		const n = a.addNode(0, 0)
		const child = a.branch()
		a.open(a.doc())
		a.select([n, child])
		a.undo() // undo open, not branch
		expect([...a.selNodes]).toEqual([])
		a.undo()
		expect([...a.selNodes]).toEqual([n])
		a.redo()
		expect([...a.selNodes]).toEqual([child])
		a.redo() // redo open, not branch
		expect([...a.selNodes]).toEqual([])
	})

	it("rejects empty, link, mixed or stale selections without editing or notifying", () => {
		const a = app()
		const n = a.addNode(0, 0)
		const m = a.addNode(150, 0)
		a.link([n], m)
		const e = a.g.linkBetween(n, m)
		a.setTitle(m, "Can redo")
		a.undo()
		let notifications = 0
		a.listen(() => notifications++)
		for (const [nodes, links] of [
			[[], []],
			[[], [e]],
			[[n], [e]],
			[[n, 123], []],
		]) {
			a.select(nodes, links)
			a.awake = a.dirty = a.unsaved = false
			const before = a.doc()
			const depth = a.history.depth
			notifications = 0
			expect(a.branch()).toBe(-1)
			expect(a.doc()).toEqual(before)
			expect([...a.selNodes]).toEqual(nodes)
			expect([...a.selLinks]).toEqual(links)
			expect([a.awake, a.dirty, a.unsaved, notifications]).toEqual([false, false, false, 0])
			expect([a.history.depth, a.history.canRedo]).toEqual([depth, true])
		}
	})

	it("branches from a near-capacity selection, then rejects a branch at node capacity", () => {
		const a = app()
		const nodes = Array.from({ length: LIMITS.nodes - 1 }, (_, i) => a.g.addNode(i, 0))
		a.select(nodes)
		const n = a.branch()
		expect(n).toBeGreaterThanOrEqual(0)
		expect([...a.g.neighbours(n)]).toEqual(nodes)
		expect(a.branch()).toBe(-1)
		expect([a.g.nodeCount, a.g.linkCount, a.history.depth]).toEqual([LIMITS.nodes, nodes.length, 1])
		expect([...a.selNodes]).toEqual([n])
	})

	it("rejects the whole multi-source branch if the remaining links cannot fit, but accepts an exact fit", () => {
		const a = app()
		const count = 512
		for (let i = 0; i < count; i++) a.g.addNode(i * 100, 0)
		for (let k = 1; a.g.linkCount < LIMITS.links - 1; k++)
			for (let i = 0; i + k < count && a.g.linkCount < LIMITS.links - 1; i++) a.g.addLink(i, i + k)
		a.select([0, 1])
		expect(a.branch()).toBe(-1)
		expect([a.g.nodeCount, a.g.linkCount, a.history.depth]).toEqual([count, LIMITS.links - 1, 0])
		expect([...a.selNodes]).toEqual([0, 1])
		a.select([0])
		const n = a.branch()
		expect(n).toBeGreaterThanOrEqual(0)
		expect([a.g.nodeCount, a.g.linkCount, a.history.depth]).toEqual([count + 1, LIMITS.links, 1])
		expect([...a.g.neighbours(n)]).toEqual([0])
	})
})

describe("any sequence of commands", () => {
	it("leaves a canvas that loads again", () => {
		let seed = 7
		const rnd = (n: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
			return seed % n
		}
		for (let run = 0; run < 20; run++) {
			const a = app()
			for (let step = 0; step < 300; step++) {
				const g = a.g
				const live: number[] = []
				for (let i = 0; i < g.nodeEnd; i++) if (g.alive(i)) live.push(i)
				const pick = () => live[rnd(live.length)]
				switch (live.length < 2 ? 0 : rnd(10)) {
					case 0:
						a.addNode(rnd(800), rnd(800))
						break
					case 1:
						a.link([rnd(g.nodeEnd)], pick()) // any slot, deleted ones too
						break
					case 2:
						a.select([pick()])
						a.deleteSelection()
						break
					case 3:
						a.undo()
						break
					case 4:
						a.redo()
						break
					case 5:
						a.setTitle(pick(), "x".repeat(rnd(300)))
						break
					case 6:
						a.select([pick()])
						a.setColor(rnd(8))
						break
					case 7: {
						const e = rnd(g.linkEnd + 1)
						if (g.linkAlive[e]) {
							a.select([], [e])
							a.setType(rnd(4) as 0 | 1 | 2 | 3)
							if (rnd(2)) a.cut(e)
						}
						break
					}
					case 8:
						a.commit()
						a.revert()
						break
					default:
						for (let k = 0; k < 10; k++) a.sim.step(1 / 120)
				}
				expect(parseDoc(a.doc())).not.toBeNull()
			}
		}
	})
})

describe("undo and the layout", () => {
	it("undoing a colour change on a canvas at rest warms nothing", () => {
		const a = settledBig()
		a.wake([0])
		for (let k = 0; k < 30; k++) a.sim.step(1 / 120)
		a.awake = false // asleep, as the frame loop leaves it: at rest, though not frozen yet
		a.select([0])
		a.setColor(3)
		a.undo()
		expect(a.sim.warmIds()).toEqual([])
	})
	it("undoing a hub's delete puts the layout back as it was: nothing moves", () => {
		const a = settledBig()
		a.awake = false
		let hub = 0
		for (let i = 0; i < a.g.nodeEnd; i++) if (a.g.degree[i] > a.g.degree[hub]) hub = i
		const before = toDoc(a.g)
		a.select([hub])
		a.deleteSelection()
		for (let k = 0; k < 1200; k++) a.sim.step(1 / 120)
		a.undo()
		for (let k = 0; k < 1200; k++) a.sim.step(1 / 120)
		expect(toDoc(a.g).nodes).toEqual(before.nodes)
		expect([...a.selNodes]).toEqual([hub])
	})
	it("an undo step recorded on the way to rest goes on to rest when it comes back", () => {
		const a = app()
		const hub = a.addNode(0, 0)
		const leaf = a.addNode(300, 0)
		a.link([leaf], hub)
		for (let k = 0; k < 3000; k++) a.sim.step(1 / 120)
		a.awake = false // as the frame loop leaves it, asleep
		a.addNode(a.g.x[leaf] + 16, a.g.y[leaf]) // on top of the leaf: it is still to make room
		const x = a.g.x[leaf]
		a.undo()
		a.redo()
		for (let k = 0; k < 600; k++) a.sim.step(1 / 120)
		expect(Math.abs(a.g.x[leaf] - x)).toBeGreaterThan(5)
	})
	it("undo to a step recorded mid-settle warms just what was warm then", () => {
		const a = settledBig()
		a.wake([0]) // a nudge: part of the canvas moving
		for (let k = 0; k < 30; k++) a.sim.step(1 / 120)
		const warm = a.sim.warmIds()
		expect(warm.length).toBeGreaterThan(0)
		expect(warm.length).toBeLessThan(300)
		a.select([0])
		a.setColor(3) // recorded now
		for (let k = 0; k < 3000; k++) a.sim.step(1 / 120)
		a.sim.freeze()
		a.undo()
		expect(a.sim.warmIds()).toEqual(warm)
	})
	it("an undo to a step taken mid-settle settles on, however soon it comes", () => {
		const a = app()
		const hub = a.addNode(0, 0)
		const leaf = a.addNode(900, 0)
		a.link([leaf], hub)
		for (let k = 0; k < 10; k++) a.sim.step(1 / 120)
		a.select([hub])
		a.setColor(3)
		a.undo() // before anything moved since
		for (let k = 0; k < 4000; k++) a.sim.step(1 / 120)
		expect(Math.hypot(a.g.x[leaf] - a.g.x[hub], a.g.y[leaf] - a.g.y[hub])).toBeLessThan(200)
	})
	it("another canvas comes back with its view", () => {
		const a = app()
		a.addNode(0, 0)
		const b = app()
		b.addNode(5000, 5000)
		a.open({ ...toDoc(b.g), view: { x: 5000, y: 5000, z: 1 } })
		a.undo()
		expect(a.view).toEqual({ x: 0, y: 0, z: 1 })
		a.redo()
		expect(a.view).toEqual({ x: 5000, y: 5000, z: 1 })
	})
	it("another canvas, however small or unnamed, has nothing 'back' in it", () => {
		const a = app()
		a.select([a.addNode(0, 0)])
		const b = app()
		for (let k = 0; k < 5; k++) b.addNode(k * 200, 0)
		a.open(toDoc(b.g))
		expect(a.selNodes.size).toBe(0)
		a.undo()
		a.redo()
		expect(a.selNodes.size).toBe(0)
	})
})

describe("a link moves what it links", () => {
	it("not a settled group nearby: the new pair makes room for itself", () => {
		const a = app()
		const s1 = a.addNode(0, 0)
		const v = a.addNode(160, 0)
		a.link([v], s1)
		a.link([a.addNode(320, 0)], v)
		const settle = () => {
			for (let k = 0; k < 2400; k++) a.sim.step(1 / 120)
		}
		settle()
		const b = a.addNode(a.g.x[v], a.g.y[v] + 150)
		const p = a.addNode(a.g.x[v] + 60, a.g.y[v] + 260)
		settle()
		const before = [0, 1, 2].map((i) => [a.g.x[i], a.g.y[i]])
		a.link([b], p)
		settle()
		for (const i of [0, 1, 2]) {
			expect(Math.hypot(a.g.x[i] - before[i][0], a.g.y[i] - before[i][1])).toBeLessThan(5)
			for (const j of [b, p]) expect(Math.hypot(a.g.x[i] - a.g.x[j], a.g.y[i] - a.g.y[j])).toBeGreaterThan(80)
		}
	})
})

describe("a loaded canvas stays put", () => {
	it("one edit after loading moves only what is near it", () => {
		const a = settledBig()
		const doc = a.doc()
		doc.links.reverse() // as after a reload: links get other ids
		a.replace(doc)
		const x0 = Float64Array.from(a.g.x)
		const y0 = Float64Array.from(a.g.y)
		a.setTitle(0, "x")
		for (let k = 0; k < 2400; k++) a.sim.step(1 / 120)
		let moved = 0
		for (let i = 0; i < a.g.nodeEnd; i++) if (Math.hypot(a.g.x[i] - x0[i], a.g.y[i] - y0[i]) > 5) moved++
		expect(moved).toBeLessThan(30) // of 600
	})
})
