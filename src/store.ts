import { get, set } from "idb-keyval"
import { type Doc, parseDoc } from "./core/doc"

const KEY = "think-doc"
/** Where a stored canvas this version cannot read is moved, so a save never destroys it. */
const UNREADABLE = "think-doc-unreadable"

/**
 * The canvas kept in this browser's IndexedDB, or null when there is none. Something stored that fails
 * validation is set aside first ("unreadable"); if even that fails, nothing may be saved ("locked").
 */
export async function loadLocal(): Promise<Doc | null | "unreadable" | "locked"> {
	let raw: unknown
	try {
		raw = await get(KEY)
	} catch {
		return null // no IndexedDB (private mode): the canvas works, it just isn't kept
	}
	if (raw === undefined) return null
	const doc = parseDoc(raw)
	if (doc) return doc
	try {
		await set(UNREADABLE, raw)
		return "unreadable"
	} catch {
		return "locked"
	}
}

export async function saveLocal(doc: Doc) {
	try {
		await set(KEY, doc)
	} catch {
		// private mode or quota: the canvas still works, it just isn't kept
	}
}
