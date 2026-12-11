import type { Op, RoomState } from "./room-model"

export const roomId = /^[a-f0-9]{32}$/
export const randomClient = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	)

export type Batch = { client: string; seq: number; ops: Op[] }
export type Journal = {
	client: string
	seq: number
	flight: Batch | null
	unsent: Op[]
}

export const MAX_QUEUED_OPS = 4096
export const MAX_QUEUED_CHARS = 2 << 20
export const newJournal = (client: string): Journal => ({ client, seq: 1, flight: null, unsent: [] })
export const count = (journal: Journal) => (journal.flight?.ops.length ?? 0) + journal.unsent.length
export class CheckpointError extends Error {}

const record = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value)
const id = (value: unknown) => typeof value === "string" && roomId.test(value)
const num = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value)
const text = (value: unknown, limit: number) => typeof value === "string" && value.length <= limit

function isOp(value: unknown): boolean {
	if (!record(value) || !id(value.id)) return false
	const data = value.value
	switch (value.kind) {
		case "node.del":
		case "link.del":
			return Object.keys(value).length === 2
		case "node.add":
			return (
				record(data) &&
				Object.keys(data).length === 5 &&
				text(data.title, 200) &&
				text(data.icon, 80) &&
				text(data.note, 100_000) &&
				num(data.color) &&
				num(data.flags) &&
				(Object.keys(value).length === 3 || (Object.keys(value).length === 4 && id(value.near)))
			)
		case "link.add":
			return (
				Object.keys(value).length === 3 &&
				record(data) &&
				Object.keys(data).length === 4 &&
				id(data.a) &&
				id(data.b) &&
				num(data.type) &&
				text(data.label, 200)
			)
		case "node.set":
			if (Object.keys(value).length !== 4) return false
			if (value.field === "title") return text(data, 200)
			if (value.field === "icon") return text(data, 80)
			if (value.field === "note") return text(data, 100_000)
			return (value.field === "color" || value.field === "flags") && num(data)
		case "link.set":
			if (Object.keys(value).length !== 4) return false
			if (value.field === "source") return id(data)
			if (value.field === "label") return text(data, 200)
			return value.field === "type" && num(data)
		default:
			return false
	}
}

export function validOps(ops: unknown): ops is Op[] {
	if (!Array.isArray(ops)) return false
	for (const op of ops) if (!isOp(op)) return false
	return true
}
// Detect accidental changes to even syntactically valid JSON (e.g. a different seq or a shorter queue).
const checksum = (data: string) => {
	let hash = 2166136261
	for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619)
	return (hash >>> 0).toString(16).padStart(8, "0")
}

export function roomStorage(token: string) {
	const prefix = `think-room-v1:${token}:`
	const key = (client: string) => prefix + client
	const expected = new WeakMap<Journal, string | null>()
	const layoutKey = `${prefix}layout`
	const verify = (journal: Journal) => {
		if (localStorage.getItem(key(journal.client)) !== (expected.get(journal) ?? null)) {
			throw new CheckpointError("Room edit checkpoint changed or disappeared. No further edits will be sent.")
		}
	}
	return {
		cached: (): unknown => JSON.parse(localStorage.getItem(`${prefix}state`) ?? "null"),
		cache: (state: RoomState) => localStorage.setItem(`${prefix}state`, JSON.stringify(state)),
		layout: (): unknown => {
			const raw = sessionStorage.getItem(layoutKey)
			if (raw !== null) return JSON.parse(raw)
			// The pre-integration journal kept layout alongside the outbox.
			const legacy = sessionStorage.getItem(prefix)
			const journal = legacy && roomId.test(legacy) ? localStorage.getItem(key(legacy)) : null
			return journal?.startsWith("{") ? JSON.parse(journal).local : undefined
		},
		saveLayout: (value: unknown) => {
			if (value === undefined) sessionStorage.removeItem(layoutKey)
			else sessionStorage.setItem(layoutKey, JSON.stringify(value))
		},
		clients: () => {
			const clients: string[] = []
			for (let i = 0; i < localStorage.length; i++) {
				const entry = localStorage.key(i)
				if (entry?.startsWith(prefix)) {
					const client = entry.slice(prefix.length)
					if (roomId.test(client)) clients.push(client)
				}
			}
			return clients
		},
		read: (client: string): Journal | undefined => {
			const raw = localStorage.getItem(key(client))
			if (raw === null) return
			try {
				const legacy = raw.startsWith("{")
				const payload = legacy ? raw : raw.slice(9)
				if (!legacy && (raw[8] !== ":" || raw.slice(0, 8) !== checksum(payload))) throw new Error()
				const value: Journal = JSON.parse(payload)
				if (
					value?.client !== client ||
					!Number.isSafeInteger(value.seq) ||
					value.seq < 1 ||
					!validOps(value.unsent) ||
					(value.flight !== null &&
						(value.flight?.client !== client ||
							value.flight.seq !== value.seq ||
							!validOps(value.flight.ops) ||
							!value.flight.ops.length)) ||
					(!legacy && (!count(value) || Object.keys(value).length !== 4))
				)
					throw new Error()
				const journal: Journal = { client, seq: value.seq, flight: value.flight, unsent: value.unsent }
				expected.set(journal, raw)
				return journal
			} catch {
				throw new CheckpointError("Room edit checkpoint is unreadable. No further edits will be sent.")
			}
		},
		verify,
		write: (journal: Journal) => {
			verify(journal)
			if (!count(journal)) {
				if (expected.get(journal) != null) localStorage.removeItem(key(journal.client))
				expected.delete(journal)
				return
			}
			const payload = JSON.stringify(journal)
			const raw = `${checksum(payload)}:${payload}`
			localStorage.setItem(key(journal.client), raw)
			expected.set(journal, raw)
		},
		// An exclusive lease lets a live client keep a clean sequence floor in memory while
		// allowing another tab to drain an abandoned outbox without allocating its next seq.
		claim: (client: string) =>
			new Promise<(() => void) | undefined>((resolve, reject) => {
				navigator.locks
					.request(key(client), { ifAvailable: true }, (lock) => {
						if (!lock) return resolve(undefined)
						return new Promise<void>((release) => resolve(release))
					})
					.catch(reject)
			}),
	}
}
