import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Op, RoomState } from "../src/room-model"
import { createRoom, startRoomSync } from "../src/room-sync"

const token = "0".repeat(32)
const id = "1".repeat(32)
const base: RoomState = {
	rev: 0,
	nodes: { [id]: { title: "Initial", icon: "", note: "", color: 0, flags: 0 } },
	links: {},
}
const set = (field: string, value: string): Op => ({ kind: "node.set", id, field, value })

type Batch = { client: string; seq: number; ops: Op[] }

function storage(initial?: Map<string, string>) {
	const data = new Map(initial)
	return {
		data,
		get length() {
			return data.size
		},
		key: (i: number) => [...data.keys()][i] ?? null,
		getItem: (key: string) => data.get(key) ?? null,
		setItem: vi.fn((key: string, value: string) => data.set(key, value)),
		removeItem: (key: string) => data.delete(key),
	}
}

function locks() {
	const held = new Set<string>()
	return {
		request: async (name: string, _options: unknown, use: (lock: object | null) => Promise<void>) => {
			if (held.has(name)) return use(null)
			held.add(name)
			try {
				await use({ name })
			} finally {
				held.delete(name)
			}
		},
	}
}

function service() {
	const state = structuredClone(base)
	const seq = new Map<string, number>()
	const events: ({ verb: "get"; etag: string | null } | { verb: "post"; batch: Batch })[] = []
	const net = { offline: false, loseAck: false, removed: false }
	const change = (field: string, value: string) => {
		state.nodes[id] = { ...state.nodes[id], [field]: value }
		state.rev++
	}
	const fetch = vi.fn(async (path: string, init?: RequestInit) => {
		const headers = new Headers(init?.headers)
		expect(headers.get("Authorization")).toBe(`Bearer ${token}`)
		if (net.offline) throw new TypeError("Network unavailable")
		if (net.removed) return new Response(null, { status: 404 })
		if (path === "/api/rooms/state") {
			const etag = headers.get("If-None-Match")
			events.push({ verb: "get", etag })
			const current = `"${state.rev}"`
			if (etag === current) return new Response(null, { status: 304, headers: { ETag: current } })
			return Response.json(state, { headers: { ETag: current } })
		}
		expect(path).toBe("/api/rooms/edits")
		expect(init?.method).toBe("POST")
		const batch: Batch = JSON.parse(String(init?.body))
		events.push({ verb: "post", batch })
		const last = seq.get(batch.client) ?? 0
		if (batch.seq > last + 1) return new Response(null, { status: 409 })
		if (batch.seq === last + 1) {
			seq.set(batch.client, batch.seq)
			for (const op of batch.ops) {
				if (op.kind !== "node.set" || typeof op.value !== "string") throw new Error("Unmodeled operation")
				change(op.field, op.value)
			}
		}
		if (net.loseAck) {
			net.loseAck = false
			throw new TypeError("Connection lost after commit")
		}
		return Response.json(state)
	})
	vi.stubGlobal("fetch", fetch)
	return {
		state,
		events,
		change,
		net,
		fetch,
		posts: () => events.flatMap((event) => (event.verb === "post" ? [event.batch] : [])),
	}
}

const handles: ReturnType<typeof startRoomSync>[] = []
function open() {
	const view = { x: 0, busy: false }
	const hooks = {
		apply: vi.fn<(state: RoomState, pending: readonly Op[]) => void>(),
		local: vi.fn(() => ({ x: view.x })),
		restoreLocal: vi.fn<(local: unknown) => void>(),
		status: vi.fn<Parameters<typeof startRoomSync>[1]["status"]>(),
		ready: vi.fn(),
		busy: () => view.busy,
	}
	const sync = startRoomSync(token, hooks)
	handles.push(sync)
	return { ...sync, ...hooks, view }
}

const tick = (ms = 20) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
	vi.useFakeTimers()
	const window = new EventTarget()
	vi.stubGlobal("addEventListener", window.addEventListener.bind(window))
	vi.stubGlobal("removeEventListener", window.removeEventListener.bind(window))
	vi.stubGlobal("localStorage", storage())
	vi.stubGlobal("sessionStorage", storage())
	vi.stubGlobal("navigator", { locks: locks() })
})

afterEach(() => {
	for (const sync of handles.splice(0)) sync.stop()
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

it("creates a room from graph content only", async () => {
	const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json({ token }, { status: 201 }))
	vi.stubGlobal("fetch", fetch)
	expect(await createRoom({ ...base, rev: 9 })).toBe(token)
	const [[path, init]] = fetch.mock.calls
	expect(path).toBe("/api/rooms")
	expect(init.method).toBe("POST")
	expect(JSON.parse(String(init.body))).toEqual({ nodes: base.nodes, links: {} })
})

it("polls an idle room with revision ETags and defers remote apply during a gesture", async () => {
	const server = service()
	const tab = open()
	await tick()
	expect(tab.apply).toHaveBeenLastCalledWith(base, [])
	expect(tab.ready).toHaveBeenCalledOnce()
	await tick(1_000)
	expect(server.events.at(-1)).toEqual({ verb: "get", etag: '"0"' })
	expect(tab.apply).toHaveBeenCalledOnce()

	tab.view.busy = true
	server.change("title", "Other browser")
	await tick(1_000)
	expect(tab.apply).toHaveBeenCalledOnce()
	expect(tab.status).toHaveBeenLastCalledWith("loading", 0, expect.stringMatching(/apply/))
	tab.view.busy = false
	await tick(100)
	expect(tab.apply).toHaveBeenLastCalledWith(server.state, [])
	expect(tab.status).toHaveBeenLastCalledWith("synced", 0, undefined)
	expect(tab.ready).toHaveBeenCalledOnce()
	tab.stop()
	const calls = server.fetch.mock.calls.length
	await tick(20_000)
	expect(server.fetch).toHaveBeenCalledTimes(calls)
})

it("restores cached state, layout and queue offline, then retries a lost ack without winning twice", async () => {
	const server = service()
	localStorage.setItem("think-doc", "personal canvas")
	const tab = open()
	await tick()
	server.net.loseAck = true
	tab.enqueue([set("title", "Draft"), set("title", "Mine")])
	await tick()
	const [sent] = server.posts()
	expect(sent).toEqual({
		client: expect.stringMatching(/^[0-9a-f]{32}$/),
		seq: 1,
		ops: [set("title", "Mine")],
	})
	expect(tab.status).toHaveBeenLastCalledWith("offline", 1, expect.any(String))

	server.change("title", "Remote won later")
	server.net.offline = true
	tab.view.x = 40
	tab.saveLocal()
	tab.enqueue([set("note", "Offline note")])
	expect(tab.local).toHaveBeenCalledOnce()
	tab.stop()
	const reloaded = open()
	await tick()
	expect(reloaded.restoreLocal).toHaveBeenCalledWith({ x: 40 })
	expect(reloaded.restoreLocal.mock.invocationCallOrder[0]).toBeLessThan(
		reloaded.apply.mock.invocationCallOrder[0],
	)
	expect(reloaded.apply).toHaveBeenLastCalledWith(base, [set("title", "Mine"), set("note", "Offline note")])
	expect(reloaded.ready).toHaveBeenCalledOnce()
	expect(reloaded.status).toHaveBeenLastCalledWith("offline", 2, expect.any(String))

	server.net.offline = false
	await tick(1_030)
	expect(reloaded.status).toHaveBeenCalledWith("reconnecting", 2, undefined)
	expect(server.posts()).toEqual([sent, sent, { ...sent, seq: 2, ops: [set("note", "Offline note")] }])
	for (const [i, event] of server.events.entries()) {
		if (event.verb === "post") expect(server.events[i - 1].verb).toBe("get")
	}
	expect(server.state.nodes[id]).toMatchObject({ title: "Remote won later", note: "Offline note" })
	expect(reloaded.apply).toHaveBeenLastCalledWith(server.state, [])
	expect(reloaded.status).toHaveBeenLastCalledWith("synced", 0, undefined)
	expect(localStorage.getItem("think-doc")).toBe("personal canvas")
})

it("gives a duplicated tab its own actor and recovers an abandoned queue", async () => {
	const server = service()
	const first = open()
	await tick()
	const cloned = storage((sessionStorage as unknown as ReturnType<typeof storage>).data)
	vi.stubGlobal("sessionStorage", cloned)
	const second = open()
	await tick()
	first.enqueue([set("title", "First")])
	second.enqueue([set("note", "Second")])
	await tick()
	const posts = server.posts()
	const firstActor = posts.find(({ ops }) =>
		ops.some((op) => op.kind === "node.set" && op.field === "title"),
	)?.client
	expect(new Set(posts.map(({ client }) => client)).size).toBe(2)
	expect(posts.map(({ seq }) => seq)).toEqual([1, 1])
	expect(server.state.nodes[id]).toMatchObject({ title: "First", note: "Second" })

	const cached = structuredClone(server.state)
	const abandoned = set("title", "Abandoned")
	server.net.offline = true
	first.enqueue([abandoned])
	first.stop()
	await tick(1_050)
	expect(second.status).toHaveBeenLastCalledWith("offline", 1, expect.any(String))
	expect(second.apply).toHaveBeenLastCalledWith(cached, [abandoned])
	expect(server.state).toEqual(cached)

	server.net.offline = false
	await tick(1_050)
	expect(server.state.nodes[id].title).toBe("Abandoned")
	expect(server.posts().at(-1)).toMatchObject({ client: firstActor, seq: 2 })
})

it("does not send unjournaled edits, retries quota failure, and distinguishes a deleted room", async () => {
	const server = service()
	const tab = open()
	await tick()
	const write = vi.mocked(localStorage.setItem).getMockImplementation()
	if (!write) throw new Error("Missing storage fixture")
	vi.mocked(localStorage.setItem).mockImplementation(() => {
		throw new DOMException("Quota exceeded", "QuotaExceededError")
	})
	tab.enqueue([set("title", "Not safe yet")])
	await tick()
	expect(tab.status).toHaveBeenLastCalledWith("error", 1, expect.stringMatching(/quota/i))
	expect(server.posts()).toHaveLength(0)

	vi.mocked(localStorage.setItem).mockImplementation(write)
	await tick(1_030)
	expect(server.state.nodes[id].title).toBe("Not safe yet")
	expect(tab.status).toHaveBeenLastCalledWith("synced", 0, undefined)
	server.net.removed = true
	await tick(1_030)
	expect(tab.status).toHaveBeenLastCalledWith("error", 0, expect.stringMatching(/deleted/))
	for (let i = 0; i < 10; i++) tab.enqueue([set("title", `Rejected ${i}`)])
	expect(tab.status).toHaveBeenLastCalledWith("error", 0, expect.stringMatching(/not queued/))
	const calls = server.fetch.mock.calls.length
	await tick(10_000)
	expect(server.fetch).toHaveBeenCalledTimes(calls)
})

const outboxes = () =>
	Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "").filter((key) =>
		/:[a-f0-9]{32}$/.test(key),
	)

it("replays a missed ACK on idle reload, then removes the clean journal without losing the cached view", async () => {
	const server = service()
	const first = open()
	await tick()
	first.view.x = 24
	first.saveLocal()
	server.net.loseAck = true
	first.enqueue([set("title", "Committed")])
	await tick()
	const [committed] = server.posts()
	first.stop()

	const retry = open()
	await tick()
	expect(server.posts()).toEqual([committed, committed])
	expect(retry.status).toHaveBeenLastCalledWith("synced", 0, undefined)
	expect(outboxes()).toEqual([])
	retry.stop()

	server.net.offline = true
	const idle = open()
	await tick()
	expect(idle.restoreLocal).toHaveBeenCalledWith({ x: 24 })
	expect(idle.apply).toHaveBeenLastCalledWith(server.state, [])
	expect(idle.status).toHaveBeenLastCalledWith("offline", 0, expect.any(String))
	server.net.offline = false
	await tick(1_100)
	expect(server.posts()).toEqual([committed, committed])
	expect(idle.status).toHaveBeenLastCalledWith("synced", 0, undefined)
	expect(outboxes()).toEqual([])
})

it("refuses to send or overwrite a changed checkpoint, including after reload", async () => {
	const server = service()
	const tab = open()
	await tick()
	tab.enqueue([set("title", "Original")])
	const [key] = outboxes()
	const raw = localStorage.getItem(key) ?? ""
	const altered = raw.replace("Original", "Tampered")
	expect(altered).not.toBe(raw)
	localStorage.setItem(key, altered)
	await tick()
	expect(server.posts()).toEqual([])
	expect(tab.status).toHaveBeenLastCalledWith("error", 1, expect.stringMatching(/checkpoint/i))
	expect(localStorage.getItem(key)).toBe(altered)
	tab.stop()

	const reloaded = open()
	await tick()
	reloaded.enqueue([set("note", "Do not skip the broken journal")])
	await tick()
	expect(reloaded.status).toHaveBeenLastCalledWith(
		"error",
		0,
		expect.stringMatching(/checkpoint.*not queued/i),
	)
	expect(server.posts()).toEqual([])
	expect(localStorage.getItem(key)).toBe(altered)
})

it("keeps a durable overlay if an ACK arrives but the new snapshot cannot be cached", async () => {
	const server = service()
	const tab = open()
	await tick()
	const write = vi.mocked(localStorage.setItem).getMockImplementation()
	if (!write) throw new Error("Missing storage fixture")
	vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
		if (key.endsWith(":state")) throw new DOMException("Quota exceeded", "QuotaExceededError")
		write(key, value)
	})
	const operation = set("title", "Accepted on server")
	tab.enqueue([operation])
	await tick()
	expect(server.posts()).toHaveLength(1)
	expect(tab.status).toHaveBeenLastCalledWith("error", 1, expect.stringMatching(/snapshot/))
	expect(outboxes()).toHaveLength(1)
	tab.stop()

	server.net.offline = true
	const reopened = open()
	await tick()
	expect(reopened.apply).toHaveBeenLastCalledWith(base, [operation])
	vi.mocked(localStorage.setItem).mockImplementation(write)
	server.net.offline = false
	await tick(1_050)
	expect(reopened.apply).toHaveBeenLastCalledWith(server.state, [])
	expect(reopened.status).toHaveBeenLastCalledWith("synced", 0, undefined)
	expect(outboxes()).toEqual([])
})

it("rejects edits when an exclusive outbox lease cannot be acquired", async () => {
	const server = service()
	vi.stubGlobal("navigator", {})
	const tab = open()
	await tick()
	for (let i = 0; i < 10; i++) tab.enqueue([set("title", `Rejected ${i}`)])
	await tick(1_100)
	expect(tab.status).toHaveBeenLastCalledWith("error", 0, expect.stringMatching(/storage.*not queued/i))
	expect(server.posts()).toEqual([])
	expect(outboxes()).toEqual([])
})
