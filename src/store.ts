import { get, set } from "idb-keyval"
import { type Doc, parseDoc } from "./core/doc"
import { io } from "./io"

const KEY = "think-doc"
/** Where a stored canvas this version cannot read is moved, so a save never destroys it. */
const UNREADABLE = "think-doc-unreadable"

export type Stored = { doc: Doc | null; problem?: "unreadable" | "locked" | "stuck" }

/**
 * The canvas kept in this browser's IndexedDB; doc is null when there is none. Something stored that
 * fails validation is set aside first ("unreadable"); if even that fails, nothing may be saved ("locked").
 */
export const loadLocal = () => io(load())

async function load(): Promise<Stored> {
	let raw: unknown
	try {
		raw = await get(KEY)
	} catch {
		return { doc: null, problem: "locked" } // a failed read is not evidence that the slot is empty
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
export const saveLocal = (doc: Doc) => io(save(doc))

async function save(doc: Doc) {
	try {
		await set(KEY, doc)
		return true
	} catch {
		return false
	}
}
