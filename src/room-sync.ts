import type { Op, RoomState } from "./room-model"
import {
	CheckpointError,
	count,
	type Journal,
	MAX_QUEUED_CHARS,
	MAX_QUEUED_OPS,
	newJournal,
	randomClient,
	roomId,
	roomStorage,
	validOps,
} from "./room-storage"

type Phase = "loading" | "synced" | "sending" | "offline" | "reconnecting" | "error"
type Hooks = {
	apply: (state: RoomState, pending: readonly Op[]) => void
	local: () => unknown
	restoreLocal: (value: unknown) => void
	status: (phase: Phase, pending: number, detail?: string) => void
	ready: () => void
	busy: () => boolean
}

const ROOMS = "/api/rooms"
const POLL = 1_000
const MAX_RETRY = 15_000
const TIMEOUT = 10_000
const MAX_OPS = 256
const MAX_OP_BYTES = (1 << 20) - 128 // reserve space for the client/sequence envelope

class RoomError extends Error {}

function check(response: Response) {
	const { status } = response
	if (status === 401 || status === 403 || status === 404 || status === 410) {
		throw new RoomError("Room is invalid, unavailable, or deleted.")
	}
	if (status === 409)
		throw new RoomError("Room edit sequence conflict. Pending edits are kept in this browser.")
	if (status === 408 || status === 429 || status >= 500)
		throw new Error(`Room service unavailable (${status}).`)
	throw new RoomError(`Room request rejected (${status}).`)
}

async function json(response: Response): Promise<unknown> {
	try {
		return await response.json()
	} catch (error) {
		if (error instanceof SyntaxError) throw new RoomError("Invalid response from room service.")
		throw error // e.g. the response body was interrupted by a lost connection
	}
}

const record = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value)

function isState(value: unknown): value is RoomState {
	return (
		record(value) &&
		typeof value.rev === "number" &&
		Number.isSafeInteger(value.rev) &&
		value.rev >= 0 &&
		record(value.nodes) &&
		record(value.links)
	)
}

async function readState(response: Response): Promise<RoomState> {
	if (response.status !== 200) check(response)
	const value = await json(response)
	if (!isState(value)) throw new RoomError("Invalid room state from room service.")
	return value
}

export async function createRoom(state: RoomState): Promise<string> {
	const response = await fetch(ROOMS, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ nodes: state.nodes, links: state.links }),
		signal: AbortSignal.timeout(TIMEOUT),
	})
	if (response.status !== 201) check(response)
	const value = await json(response)
	if (!record(value) || typeof value.token !== "string" || !roomId.test(value.token)) {
		throw new RoomError("Invalid invite token from room service.")
	}
	return value.token
}

function append(unsent: Op[], ops: Op[]) {
	for (const op of ops) {
		const last = unsent.at(-1)
		// No intervening op can depend on the overwritten value; never touch a sealed batch.
		if (
			(op.kind === "node.set" || op.kind === "link.set") &&
			last?.kind === op.kind &&
			last.id === op.id &&
			last.field === op.field
		) {
			unsent[unsent.length - 1] = op
		} else {
			unsent.push(op)
		}
	}
}

function seal(journal: Journal) {
	const encoder = new TextEncoder()
	let size = 0
	let n = 0
	for (const op of journal.unsent) {
		size += encoder.encode(JSON.stringify(op)).byteLength + 1
		if (n === MAX_OPS || (n && size > MAX_OP_BYTES)) break
		n++
	}
	return { client: journal.client, seq: journal.seq, ops: journal.unsent.splice(0, n) }
}

export function startRoomSync(token: string, hooks: Hooks) {
	const store = roomStorage(token)
	const abort = new AbortController()
	const { signal } = abort
	const leases = new Map<string, () => void>()
	const recovered = new Map<string, Journal>()
	const dirty = new Set<Journal>()
	const own = newJournal(randomClient())
	let state: RoomState | undefined
	let layout: unknown
	let initialized = false
	let painted = false
	let changed = false
	let running = false
	let fatal = roomId.test(token) ? undefined : "Invalid room invite token."
	let storageError: string | undefined
	let recoveryError = false
	let writeError: string | undefined
	let layoutError: string | undefined
	let rejected: string | undefined
	let cacheDirty = false
	let ack: Journal | undefined
	let phase: Phase = "loading"
	let detail: string | undefined
	let failures = 0
	let timer: ReturnType<typeof setTimeout> | undefined
	let paintTimer: ReturnType<typeof setTimeout> | undefined
	let lastStatus: string | undefined

	const journals = () => [...recovered.values(), own]
	const pending = () => journals().reduce((sum, journal) => sum + count(journal), 0)
	const report = () => {
		if (signal.aborted) return
		const issue =
			fatal ??
			storageError ??
			writeError ??
			layoutError ??
			(recoveryError
				? "Room storage could not be read. Pending edits are not being sent."
				: cacheDirty
					? "Room snapshot could not be saved for offline use."
					: undefined)
		const problem = rejected ? [issue, rejected].filter(Boolean).join(" ") : issue
		const deferred = phase === "synced" && changed
		const count = pending()
		const shown = deferred ? "loading" : phase === "synced" && count ? "sending" : phase
		const args = [
			problem ? "error" : shown,
			count,
			problem ?? (deferred ? "Waiting to apply room changes." : detail),
		] as const
		const key = JSON.stringify(args)
		if (key === lastStatus) return
		lastStatus = key
		hooks.status(...args)
	}
	const storageMessage = (error: unknown, subject: string) =>
		error instanceof Error && error.name === "QuotaExceededError"
			? `Browser storage quota exceeded. ${subject} could not be saved.`
			: `${subject} could not be saved in this browser.`
	const persist = (journal: Journal) => {
		dirty.add(journal)
		if (storageError || !leases.has(journal.client)) return false
		try {
			store.write(journal)
		} catch (error) {
			if (error instanceof CheckpointError) storageError = error.message
			else writeError = storageMessage(error, "Room edits")
			return false
		}
		dirty.delete(journal)
		if (!dirty.size) writeError = undefined
		return true
	}
	const checkpoints = () => {
		try {
			for (const journal of journals()) store.verify(journal)
			return true
		} catch (error) {
			if (error instanceof CheckpointError) storageError = error.message
			else recoveryError = true
			return false
		}
	}
	const release = (client: string) => {
		leases.get(client)?.()
		leases.delete(client)
	}
	const claim = async (client: string) => {
		const unlock = await store.claim(client)
		if (!unlock) return false
		if (signal.aborted) {
			unlock()
			return false
		}
		leases.set(client, unlock)
		return true
	}
	const paint = () => {
		clearTimeout(paintTimer)
		if (!initialized || !state || !changed || signal.aborted || rejected) return
		if (hooks.busy()) {
			paintTimer = setTimeout(paint, 80)
			return
		}
		changed = false
		if (!painted && layout !== undefined) hooks.restoreLocal(layout)
		if (signal.aborted) return
		hooks.apply(
			state,
			journals().flatMap(({ flight, unsent }) => [...(flight?.ops ?? []), ...unsent]),
		)
		if (!painted && !signal.aborted) {
			painted = true
			hooks.ready()
		}
		report()
	}
	const cache = () => {
		if (!cacheDirty || !state) return
		try {
			store.cache(state)
			cacheDirty = false
		} catch {
			// The authoritative snapshot can be reacquired; the outbox is written separately.
		}
	}
	const confirm = (next: RoomState) => {
		if (state && next.rev <= state.rev) return
		state = next
		changed = cacheDirty = true
		cache()
	}
	const checkpointAck = () => {
		// Do not drop the durable overlay while offline reload would still use pre-ACK state.
		if (!ack || cacheDirty || storageError) return
		ack.seq++
		ack.flight = null
		changed = true
		persist(ack)
		ack = undefined
	}
	const request = (path: string, init?: RequestInit) =>
		fetch(`${ROOMS}/${path}`, {
			...init,
			cache: "no-store",
			headers: { ...init?.headers, Authorization: `Bearer ${token}` },
			signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
		})
	const recover = async () => {
		for (const client of store.clients()) {
			if (signal.aborted || leases.has(client) || !(await claim(client))) continue
			try {
				const journal = store.read(client)
				if (journal && (count(journal) || !persist(journal))) {
					recovered.set(client, journal)
					changed ||= count(journal) > 0
				}
			} finally {
				if (!recovered.has(client)) release(client)
			}
		}
	}
	const schedule = (delay: number) => {
		clearTimeout(timer)
		if (initialized && !running && !signal.aborted && !fatal) timer = setTimeout(() => void sync(), delay)
	}
	const sync = async () => {
		if (signal.aborted || running || fatal) return
		running = true
		let delay = POLL
		try {
			for (const journal of dirty) persist(journal)
			cache()
			if (!storageError && checkpoints()) {
				try {
					await recover()
					recoveryError = false
				} catch (error) {
					if (error instanceof CheckpointError) storageError = error.message
					else recoveryError = true
				}
			}
			if (signal.aborted) return
			checkpointAck()
			paint() // An adopted outbox changes the local overlay even without a network response.
			if (signal.aborted) return
			if (failures) {
				phase = "reconnecting"
				detail = undefined
				report()
			}
			const response = await request("state", { headers: state ? { "If-None-Match": `"${state.rev}"` } : {} })
			if (response.status !== 304 || !state) {
				const next = await readState(response)
				if (signal.aborted) return
				confirm(next)
			}
			if (signal.aborted) return
			checkpointAck()
			paint()
			const journal = journals().find((entry) => count(entry))
			if (
				journal &&
				!ack &&
				!storageError &&
				!recoveryError &&
				!dirty.size &&
				!signal.aborted &&
				checkpoints()
			) {
				journal.flight ??= seal(journal)
				if (persist(journal)) {
					phase = "sending"
					detail = undefined
					report()
					if (signal.aborted) return
					if (checkpoints()) {
						const next = await readState(
							await request("edits", {
								method: "POST",
								headers: { "Content-Type": "application/json" },
								body: JSON.stringify(journal.flight),
							}),
						)
						if (signal.aborted) return
						ack = journal
						confirm(next)
						checkpointAck()
						paint()
					}
				}
			}
			for (const [client, entry] of recovered) {
				if (!count(entry) && !dirty.has(entry)) {
					recovered.delete(client)
					release(client)
				}
			}
			failures = 0
			phase = pending() ? "sending" : "synced"
			detail = undefined
			if (pending() && !ack && !storageError && !recoveryError && !dirty.size) delay = 0
		} catch (error) {
			if (signal.aborted) return
			if (error instanceof RoomError) fatal = error.message
			else if (error instanceof CheckpointError) storageError = error.message
			else {
				phase = "offline"
				detail = error instanceof Error ? error.message : undefined
				delay = Math.min(MAX_RETRY, POLL * 2 ** Math.min(failures++, 4))
			}
		} finally {
			running = false
			report()
			schedule(delay)
		}
	}
	const online = () => schedule(0)
	globalThis.addEventListener("online", online)
	report()
	const init = async () => {
		if (!fatal) {
			try {
				const cached = store.cached()
				if (isState(cached)) state = cached
			} catch {
				// The server can replace an unreadable cached snapshot, never an unreadable journal.
			}
			try {
				layout = store.layout()
				if (layout !== undefined) store.saveLayout(layout)
			} catch (error) {
				layoutError = storageMessage(error, "Room layout")
			}
			try {
				if (!(await claim(own.client))) throw new Error("Room journal unavailable")
				if (signal.aborted) return
				persist(own)
			} catch {
				if (signal.aborted) return
				storageError = "Room edit storage is unavailable. Edits cannot be queued."
			}
		}
		if (!fatal && !storageError && !signal.aborted) {
			try {
				await recover()
			} catch (error) {
				if (error instanceof CheckpointError) storageError = error.message
				else recoveryError = true
			}
		}
		if (signal.aborted) return
		initialized = true
		changed = true
		paint()
		void sync()
	}
	void init()
	const saveLocal = () => {
		if (signal.aborted || !roomId.test(token)) return
		try {
			store.saveLayout(hooks.local())
			layoutError = undefined
		} catch (error) {
			layoutError = storageMessage(error, "Room layout")
		}
		report()
	}
	const reject = (reason: string) => {
		// The app may have applied the edit optimistically. Do not overwrite that view or
		// accept later diffs against its now-unreliable floor.
		rejected ??= `${reason} This edit and later edits are not queued. Reopen the room to resume.`
		report()
	}
	return {
		enqueue: (ops: Op[]) => {
			if (signal.aborted || !ops.length || rejected) return
			if (!initialized || fatal || storageError || recoveryError || dirty.size)
				return reject("Room edits are blocked.")
			if (ops.length > MAX_QUEUED_OPS || !validOps(ops)) return reject("Invalid or oversized room edit.")
			const unsent = own.unsent.slice()
			append(unsent, structuredClone(ops))
			const candidate = { ...own, unsent }
			if (count(candidate) > MAX_QUEUED_OPS || JSON.stringify(candidate).length > MAX_QUEUED_CHARS) {
				return reject("Room edit queue is full.")
			}
			own.unsent = unsent
			if (leases.has(own.client)) persist(own)
			report()
			if (!failures) schedule(0)
		},
		stop: () => {
			abort.abort()
			clearTimeout(timer)
			clearTimeout(paintTimer)
			globalThis.removeEventListener("online", online)
			for (const client of leases.keys()) release(client)
		},
		saveLocal,
	}
}
