import { deflateSync, Inflate, strFromU8, strToU8 } from "fflate"
import { type Doc, parseDoc } from "./core/doc"

/** Links up to this long carry the canvas in the URL itself; longer ones go through the server. */
const MAX_INLINE = 4000
const INLINE = "#c="
const STORED = "#s="

const toBase64Url = (b: Uint8Array) => {
	let s = ""
	for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
	return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}
const fromBase64Url = (s: string) =>
	Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0))

const json = (doc: Doc) => strToU8(JSON.stringify(doc))
export const pack = (doc: Doc) => deflateSync(json(doc), { level: 9 })

/** Largest inflated canvas accepted: stops a tiny link from expanding into gigabytes. */
const MAX_INFLATED = 32 * 1024 * 1024

/** Inflates and validates; null for anything that isn't a well-formed canvas. */
export function unpack(bytes: Uint8Array): Doc | null {
	try {
		const chunks: Uint8Array[] = []
		let size = 0
		const inflate = new Inflate((chunk) => {
			size += chunk.length
			if (size > MAX_INFLATED) throw new Error("too large")
			chunks.push(chunk)
		})
		inflate.push(bytes, true)
		const raw = new Uint8Array(size)
		let at = 0
		for (const c of chunks) {
			raw.set(c, at)
			at += c.length
		}
		return parseDoc(JSON.parse(strFromU8(raw)))
	} catch {
		return null
	}
}

/** A failure with a message meant for the person sharing. */
export class ShareError extends Error {
	override name = "ShareError"
}

/** A link to a snapshot of the canvas: inline when small, else stored by the server. */
export async function shareLink(doc: Doc): Promise<string> {
	const raw = json(doc)
	// what no one could open (see unpack) is not worth a link
	if (raw.length > MAX_INFLATED) throw new ShareError("This canvas is too large to share.")
	const bytes = deflateSync(raw, { level: 9 })
	const base = location.href.split("#")[0]
	const inline = toBase64Url(bytes)
	if (inline.length <= MAX_INLINE) return base + INLINE + inline
	const res = await fetch("/api/shares", {
		method: "POST",
		body: bytes as BodyInit,
		headers: { "Content-Type": "application/octet-stream" },
	})
	if (!res.ok)
		throw new ShareError(
			res.status === 413
				? "This canvas is too large to share."
				: res.status === 400
					? "The server could not read this canvas."
					: res.status === 429
						? "Too many shares at once. Try again in a minute."
						: "Sharing is not available here.",
		)
	return base + STORED + (await res.text())
}

/**
 * Reads the shared canvas from a URL hash; null if it is broken or gone. Throws if it could not be
 * fetched just now (offline, a server error): the link may well work later.
 */
export async function readShareLink(hash: string): Promise<Doc | null> {
	if (hash.startsWith(INLINE)) {
		try {
			return unpack(fromBase64Url(hash.slice(INLINE.length)))
		} catch {
			return null
		}
	}
	const id = hash.slice(STORED.length)
	if (!hash.startsWith(STORED) || !/^[\w-]{16}$/.test(id)) return null
	const res = await fetch(`/api/shares/${id}`)
	if (res.status === 404) return null
	if (!res.ok) throw new Error(`share: ${res.status}`)
	return unpack(new Uint8Array(await res.arrayBuffer()))
}
