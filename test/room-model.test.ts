import { describe, expect, it } from "vitest"
import { App } from "../src/app"
import { LIMITS } from "../src/core/doc"
import { F, Link } from "../src/core/graph"
import { type ID, type NodeData, type Op, RoomModel, type RoomState } from "../src/room-model"

const id = (n: number): ID => n.toString(16).padStart(32, "0")
const idea = (title: string): NodeData => ({ title, icon: "", note: "", color: 0, flags: 0 })
const empty: RoomState = { rev: 1, nodes: {}, links: {} }

function board() {
	const app = new App()
	const a = app.addNode(0, 0)
	const b = app.addNode(200, 0)
	app.setTitle(a, "A")
	app.setTitle(b, "B")
	app.link([a], b)
	const e = app.g.linkBetween(a, b)
	const model = new RoomModel(app)
	const seed = model.seed()
	model.apply(seed, [])
	const [aid, bid] = Object.keys(seed.nodes)
	const [eid] = Object.keys(seed.links)
	return { app, model, seed, a, b, e, aid, bid, eid }
}

describe("room graph adapter", () => {
	it("exports semantic fields and captures App field edits, never layout, positions, or transient flags", () => {
		const { app, model, seed, a, e, aid, bid, eid } = board()
		const { g } = app
		expect(new Set([aid, bid, eid]).size).toBe(3)
		for (const key of [aid, bid, eid]) expect(key).toMatch(/^[a-f0-9]{32}$/)
		expect(seed).toEqual({
			rev: 0,
			nodes: { [aid]: { ...idea("A"), flags: F.Linked }, [bid]: { ...idea("B"), flags: F.Linked } },
			links: { [eid]: { a: aid, b: bid, label: "", type: Link.Group } },
		})
		g.x[a] = 100.25
		g.y[a] = -20
		g.vx[a] = 5
		g.flags[a] |= F.Pinned | F.Held
		app.view.z = 2
		app.select([a])
		expect(model.capture()).toEqual([])

		app.setTitle(a, "New")
		app.setNote(a, "**note**")
		app.setIcon(a, "emoji:🌱")
		app.setColor(3)
		app.select([], [e])
		app.setType(Link.Depends)
		app.flip()
		app.setLinkLabel(e, " Why? ")
		expect(model.capture()).toEqual([
			{ kind: "node.set", id: aid, field: "title", value: "New" },
			{ kind: "node.set", id: aid, field: "icon", value: "emoji:🌱" },
			{ kind: "node.set", id: aid, field: "note", value: "**note**" },
			{ kind: "node.set", id: aid, field: "color", value: 3 },
			{ kind: "node.set", id: aid, field: "flags", value: F.Linked | F.UserColor },
			{ kind: "link.set", id: eid, field: "source", value: bid },
			{ kind: "link.set", id: eid, field: "type", value: Link.Depends },
			{ kind: "link.set", id: eid, field: "label", value: "Why?" },
		])
		expect(model.capture()).toEqual([])
	})

	it("distinguishes recycled node and link slots within a single synchronous change", () => {
		const { app, model, a, b, e, aid, bid, eid } = board()
		const { g } = app
		g.removeLink(e)
		expect(g.addLink(a, b)).toBe(e)
		const linkOps = model.capture()
		const replacement = linkOps.find((op) => op.kind === "link.add")?.id
		expect(replacement).toMatch(/^[a-f0-9]{32}$/)
		expect(replacement).not.toBe(eid)
		expect(linkOps).toEqual([
			{ kind: "link.del", id: eid },
			{ kind: "link.add", id: replacement, value: { a: aid, b: bid, type: Link.Group, label: "" } },
		])

		g.removeNodes([a])
		expect(g.addNode(0, 0)).toBe(a)
		g.title[a] = "A" // same slot and same visible contents must still get a distinct identity
		g.flags[a] |= F.Linked
		expect(g.addLink(a, b)).toBe(e)
		model.local() // persisting layout must not consume the deletion or replace the new IDs
		const ops = model.capture()
		const added = ops.find((op) => op.kind === "node.add")?.id
		const addedLink = ops.find((op) => op.kind === "link.add")?.id
		expect(added).toMatch(/^[a-f0-9]{32}$/)
		expect(added).not.toBe(aid)
		expect(addedLink).toMatch(/^[a-f0-9]{32}$/)
		expect(addedLink).not.toBe(replacement)
		expect(ops).toEqual([
			{ kind: "node.del", id: aid },
			{ kind: "node.add", id: added, value: { ...idea("A"), flags: F.Linked }, near: bid },
			{
				kind: "link.add",
				id: addedLink,
				value: {
					a: added,
					b: bid,
					type: Link.Group,
					label: "",
				},
			},
		])
	})

	it("joins without seeding an unrelated private canvas", () => {
		const app = new App()
		const i = app.addNode(88, 98)
		app.setTitle(i, "Private")
		const model = new RoomModel(app)
		expect(model.capture()).toEqual([])
		const canonical = { ...empty, nodes: { [id(1)]: idea("Shared") } }
		model.apply(canonical, [])
		expect(model.seed()).toEqual(canonical)
		expect(app.selNodes.size).toBe(0)
		expect(app.history.canUndo).toBe(false)
		expect(model.capture()).toEqual([])
	})

	it("replays pending writes with source assignment, cascade and unordered-pair convergence", () => {
		const a = id(1),
			b = id(2),
			c = id(3),
			e = id(4),
			loser = id(5),
			incident = id(6)
		const state: RoomState = {
			rev: 2,
			nodes: { [a]: idea("A"), [b]: idea("B"), [c]: idea("C") },
			links: {
				[e]: { a, b, type: Link.Depends, label: "winner" },
				[incident]: { a, b: c, type: 0, label: "" },
			},
		}
		const source: Op = { kind: "link.set", id: e, field: "source", value: b }
		const pending: Op[] = [
			{ kind: "link.add", id: loser, value: { a: b, b: a, type: 0, label: "loser" } },
			{ kind: "link.set", id: loser, field: "label", value: "ignored" },
			source,
			source,
			{ kind: "link.set", id: e, field: "flip", value: a },
			{ kind: "node.del", id: c },
			{ kind: "node.set", id: c, field: "title", value: "stale" },
			{ kind: "link.set", id: incident, field: "label", value: "stale" },
		]
		const model = new RoomModel(new App())
		model.apply(state, pending)
		expect(model.seed()).toEqual({
			rev: state.rev,
			nodes: { [a]: idea("A"), [b]: idea("B") },
			links: { [e]: { a: b, b: a, type: Link.Depends, label: "winner" } },
		})
		expect(state.links[e].a).toBe(a)
		expect(model.capture()).toEqual([])
	})

	it("does not resurrect a formerly confirmed node or link while their original adds are pending", () => {
		const { app, model, seed, b, aid, bid, eid } = board()
		const retry: Op[] = [
			{ kind: "node.add", id: aid, value: seed.nodes[aid] },
			{ kind: "link.add", id: eid, value: seed.links[eid] },
		]
		const remoteDeletion = { ...empty, nodes: { [bid]: seed.nodes[bid] } }
		app.g.vx[b] = 3
		model.apply(remoteDeletion, retry)
		model.apply({ ...remoteDeletion, rev: 2 }, retry)
		expect(model.seed()).toEqual({ ...remoteDeletion, rev: 2 })
		expect(app.g.vx[b]).toBe(3)
		expect(model.capture()).toEqual([])
	})

	it("does not resurrect a confirmed link after link-only deletion while its add is pending", () => {
		const { app, model, seed, a, b, eid } = board()
		const retry: Op[] = [{ kind: "link.add", id: eid, value: seed.links[eid] }]
		for (const rev of [1, 2]) {
			model.apply({ rev, nodes: seed.nodes, links: {} }, retry)
			expect(app.g.nodeCount).toBe(2)
			expect(app.g.linkBetween(a, b)).toBe(-1)
			expect(model.seed().links).toEqual({})
		}
	})

	it("projects remote content in place, places a new neighbour locally, and leaves no-op polls silent", () => {
		const { app, model, seed, a, b, e, aid, bid, eid } = board()
		const { g } = app
		const c = id(3),
			edge = id(4)
		app.select([], [e])
		app.setLinkLabel(e, "typing")
		const queue = model.capture()
		const events: string[] = []
		app.listen((event) => events.push(event))
		g.x[b] = 2500.125
		g.y[b] = 670.5
		g.vx[b] = 2
		g.vy[b] = -3
		app.view.x = -1500
		app.awake = false
		const state: RoomState = {
			rev: 2,
			nodes: {
				...seed.nodes,
				[aid]: { ...seed.nodes[aid], note: "Remote note" },
				[c]: idea("New neighbour"),
			},
			links: { ...seed.links, [edge]: { a: c, b: bid, type: Link.Group, label: "" } },
		}
		model.apply(state, queue)
		const neighbour = [...g.neighbours(b)].find((i) => i !== a) as number
		expect(g.title[neighbour]).toBe("New neighbour")
		expect(Math.hypot(g.x[neighbour] - g.x[b], g.y[neighbour] - g.y[b])).toBeLessThan(250)
		expect([g.x[b], g.y[b], g.vx[b], g.vy[b], app.view.x, app.awake]).toEqual([
			2500.125,
			670.5,
			2,
			-3,
			-1500,
			true,
		])
		expect([...app.selLinks]).toEqual([e])
		expect(g.linkLabels.get(e)).toBe("typing")
		expect(g.note[a]).toBe("Remote note")
		expect(app.history.canUndo).toBe(false)
		model.apply(structuredClone(state), [...queue])
		model.apply(
			{ ...state, rev: 3, links: { ...state.links, [eid]: { ...state.links[eid], label: "typing" } } },
			[],
		)
		expect(events).toEqual(["geometry"])
		expect(model.capture()).toEqual([])
	})

	it("places incremental islands and siblings apart, even where the view meets a coordinate bound", () => {
		const app = new App()
		const model = new RoomModel(app)
		const { g } = app
		app.view.x = app.view.y = LIMITS.coord
		let state = empty
		const point = (i: number) => [g.x[i], g.y[i]] as const
		const gap = ([x, y]: readonly [number, number], [u, v]: readonly [number, number]) =>
			Math.hypot(x - u, y - v)
		for (let n = 1; n <= 16; n++) {
			const node = id(n)
			const anchor = id(1)
			const branch = n > 6
			state = {
				rev: n + 1,
				nodes: { ...state.nodes, [node]: idea(`Idea ${n}`) },
				links: branch
					? { ...state.links, [id(n + 50)]: { a: anchor, b: node, label: "", type: Link.Group } }
					: state.links,
			}
			model.apply(state, [])
			const here = point(n - 1)
			for (const v of here) expect(Math.abs(v)).toBeLessThanOrEqual(LIMITS.coord)
			for (let i = 0; i < n - 1; i++) expect(gap(here, point(i))).toBeGreaterThan(180)
			if (branch) expect(gap(here, point(0))).toBeLessThan(850)
		}
		expect(model.capture()).toEqual([])
	})

	it("settles remote springs locally without making layout edits or tearing them", () => {
		const app = new App()
		const model = new RoomModel(app)
		const a = id(1),
			b = id(2),
			unrelated = id(3),
			e = id(4)
		const initial: RoomState = {
			...empty,
			nodes: { [a]: idea("A"), [b]: idea("B"), [unrelated]: idea("Other") },
		}
		model.apply(initial, [])
		const { g } = app
		g.x[1] = 900
		g.x[2] = 3000
		const distance = () => Math.hypot(g.x[0] - g.x[1], g.y[0] - g.y[1])
		const before = distance()
		const state = { ...initial, rev: 2, links: { [e]: { a, b, label: "", type: Link.Group } } }
		model.apply(state, [])
		expect(app.awake).toBe(true)
		for (let i = 0; i < 240; i++) app.sim.step(1 / 120)
		expect(distance()).toBeLessThan(before / 2)
		expect(g.x[2]).toBe(3000)
		expect(model.seed()).toEqual(state)
		expect(model.capture()).toEqual([])
		expect(app.unsaved).toBe(false)
	})

	it("restores private layout and pending entity IDs across reload, including idempotent retry", () => {
		const { app, model, seed, a, aid } = board()
		app.select([a])
		const child = app.branch()
		app.setTitle(child, "Offline child")
		const queue = model.capture()
		const node = queue.find((op) => op.kind === "node.add")
		expect(node?.near).toBe(aid)
		app.g.x[child] = 249.125
		app.g.y[child] = -56.25
		app.view.z = 1.8
		const saved = JSON.parse(JSON.stringify(model.local()))
		const reloaded = new App()
		const restored = new RoomModel(reloaded)
		restored.restoreLocal(saved)
		restored.apply(seed, queue)
		const ids = restored.seed()
		expect(ids.nodes[node?.id as ID].title).toBe("Offline child")
		expect(Object.keys(ids.links)).toEqual(
			expect.arrayContaining(queue.filter((op) => op.kind === "link.add").map(({ id }) => id)),
		)
		expect([reloaded.g.x[child], reloaded.g.y[child], reloaded.view.z]).toEqual([249.125, -56.25, 1.8])
		restored.apply({ ...ids, rev: 4 }, queue) // the response to the original batch might have been lost
		expect(restored.capture()).toEqual([])
		expect(reloaded.g.nodeCount).toBe(3)
		expect(reloaded.g.linkCount).toBe(2)
	})

	it("keeps IDs through local undo and a cancelled blade, but clears vulnerable undo after remote edits", () => {
		const { app, model, seed, a, b, e, aid, bid, eid } = board()
		app.setTitle(a, "Before undo")
		const queue = model.capture()
		model.apply(
			{ ...seed, rev: 1, nodes: { ...seed.nodes, [aid]: { ...seed.nodes[aid], title: "Before undo" } } },
			[],
		)
		expect(app.history.canUndo).toBe(true)
		app.undo()
		expect(model.capture()).toEqual([{ kind: "node.set", id: aid, field: "title", value: "A" }])

		app.dragging = true
		app.commit()
		app.cut(e)
		model.local()
		expect(model.capture()).toEqual([])
		app.dragging = false
		app.revert()
		expect(app.g.linkBetween(a, b)).toBeGreaterThanOrEqual(0)
		expect(model.capture()).toEqual([])

		app.setTitle(a, "Before undo")
		expect(model.capture()).toEqual(queue)
		model.apply(
			{
				...seed,
				rev: 3,
				nodes: { ...seed.nodes, [aid]: { ...seed.nodes[aid], title: "Overlapping remote" } },
			},
			queue,
		)
		expect(app.history.canUndo).toBe(false)
		expect(app.g.title[a]).toBe("Before undo")
		app.sim.onTear(e)
		app.g.removeLink(e) // Simulation invokes the callback just before removing the spring.
		expect(app.g.linkBetween(a, b)).toBe(e)
		expect(model.capture()).toEqual([])
		app.dragging = true
		app.sim.onTear(e)
		app.g.removeLink(e)
		expect(model.capture()).toEqual([])
		app.dragging = false
		expect(model.capture()).toEqual([{ kind: "link.del", id: eid }])
		expect(model.seed().nodes[bid].title).toBe("B")
	})
})
