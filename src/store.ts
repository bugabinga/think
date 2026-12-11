import { get, set } from "idb-keyval"
import { type Doc, parseDoc } from "./core/doc"

const KEY = "think-doc"
/** Where a stored canvas this version cannot read is moved, so a save never destroys it. */
const UNREADABLE = "think-doc-unreadable"

/** IndexedDB silent this long (ms) is stuck, as it can be: nothing is saved over what it may hold. */
const PATIENCE = 3000
const STUCK = new Error("IndexedDB is not answering")

export type Stored = { doc: Doc | null; problem?: "unreadable" | "locked" }

/**
 * The canvas kept in this browser's IndexedDB; doc is null when there is none. Something stored that
 * fails validation is set aside first ("unreadable"); if even that fails, nothing may be saved ("locked").
 */
export async function loadLocal(): Promise<Stored> {
	let raw: unknown
	try {
		raw = await Promise.race([get(KEY), new Promise((_, stuck) => setTimeout(stuck, PATIENCE, STUCK))])
	} catch (e) {
		if (e === STUCK) return { doc: null, problem: "locked" }
		return { doc: null } // no IndexedDB (private mode): the canvas works, it just isn't kept
	}
	if (raw === undefined) return { doc: null }
	const doc = parseDoc(raw)
	if (doc) return { doc }
	try {
		await set(UNREADABLE, raw)
		return { doc: null, problem: "unreadable" }
	} catch {
		return { doc: null, problem: "locked" }
	}
}

/** Keeps the canvas; false if it could not (private mode or quota: the canvas still works, it isn't kept). */
export async function saveLocal(doc: Doc) {
	try {
		await set(KEY, doc)
		return true
	} catch {
		return false
	}
}
