import { del, get, set } from "idb-keyval"
import { type Doc, parseDoc } from "./core/doc"

const KEY = "think-doc"

/** The canvas, kept in this browser's IndexedDB. */
export async function loadLocal(): Promise<Doc | null> {
	try {
		return parseDoc(await get(KEY))
	} catch {
		return null
	}
}

export async function saveLocal(doc: Doc) {
	try {
		await set(KEY, doc)
	} catch {
		// private mode or quota: the canvas still works, it just isn't kept
	}
}

export const clearLocal = () => del(KEY)
