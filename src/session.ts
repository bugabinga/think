import type { App } from "./app"
import type { Doc } from "./core/doc"
import { loadLocal, saveLocal } from "./store"
import { $, h } from "./ui/dom"
import { toast } from "./ui/toast"

const EMPTY: Doc = { v: 1, nodes: [], links: [] }
/** Whether the URL carries a shared canvas: inline (#c=) or stored by the server (#s=). */
const isShareLink = (hash: string) => /^#[cs]=/.test(hash)
/** Sharing needs compression: loaded only when a link is made or opened. */
const sharing = () => import("./share")

/**
 * Where the canvas comes from and goes to. Your own canvas lives in IndexedDB; a share link in the URL
 * shows a snapshot instead, never saved over yours until you keep it. Leaving the link (back, or
 * clearing the hash) returns to your own.
 *
 * Every step that awaits is tagged: only the newest may apply its result, so quick back and forward
 * can never save a shared canvas as your own. Only a tab that changed something saves, so a stale
 * tab in the background does not overwrite newer work from another.
 */
export function startSession(app: App) {
	let writable = false // false until loaded, and for good if the stored canvas could not be set aside
	let viewing = false
	let latest = 0
	const banner = $("banner")

	// other tabs of this canvas: each save is announced, and a tab with nothing unsaved follows it
	const tabs = new BroadcastChannel("think")
	const save = () => {
		if (!writable || viewing || !app.unsaved) return
		app.unsaved = false
		saveLocal(app.doc()).then(() => tabs.postMessage("saved"))
	}
	tabs.onmessage = async () => {
		if (viewing || app.unsaved || app.dragging) return
		const got = await own()
		if (!got || typeof got.stored !== "object" || !got.stored || viewing || app.unsaved) return
		app.replace(got.stored, true) // keeps this tab's view and selection
		app.history.clear()
		app.emit()
		app.unsaved = false
	}
	const show = (doc: Doc, shared: boolean) => {
		viewing = shared
		banner.hidden = !shared
		app.replace(doc)
		app.history.clear()
		app.emit()
		app.unsaved = false // just loaded: nothing of this tab's to save yet
	}
	const clearHash = () => history.replaceState(null, "", location.pathname + location.search)
	/** Loads your own canvas; undefined if this step was overtaken by a newer one. */
	const own = async () => {
		const run = ++latest
		const stored = await loadLocal()
		return run === latest ? { stored } : undefined
	}
	const home = async () => {
		const got = await own()
		if (got) show(typeof got.stored === "object" && got.stored ? got.stored : EMPTY, false)
	}

	async function follow() {
		if (!isShareLink(location.hash)) {
			if (viewing) await home()
			return
		}
		save()
		const run = ++latest
		const doc = await (await sharing()).readShareLink(location.hash)
		if (run !== latest) return
		if (doc) return show(doc, true)
		clearHash()
		toast("This share link is broken or no longer available.")
		if (viewing) await home()
	}

	$("keep").onclick = async () => {
		const got = await own()
		if (!got || !viewing) return
		const previous = got.stored
		clearHash()
		viewing = false
		banner.hidden = true
		app.unsaved = true
		save()
		if (!writable) return toast("Kept here, but it cannot be saved.")
		if (typeof previous === "object" && previous)
			toast(
				"Kept. It replaced your previous canvas.",
				[
					[
						"Undo",
						() => {
							show(previous, false)
							app.unsaved = true
							save()
						},
					],
				],
				8000,
			)
	}
	$("back").onclick = () => {
		clearHash()
		home()
	}
	$("share").onclick = () => {
		const doc = app.doc()
		copy(sharing().then((m) => m.shareLink(doc)))
	}

	let saveTimer = 0
	app.listen(() => {
		clearTimeout(saveTimer)
		saveTimer = window.setTimeout(save, 400)
	})
	addEventListener("pagehide", save)
	document.addEventListener("visibilitychange", () => document.hidden && save())
	addEventListener("hashchange", follow)

	return {
		save,
		async start() {
			const stored = (await own())?.stored
			if (stored === "locked")
				toast("Your saved canvas could not be read. It is left untouched; changes here are not saved.", [
					["OK", () => {}],
				])
			else if (stored === "unreadable")
				toast("Your saved canvas could not be read. It was set aside; starting fresh.", [["OK", () => {}]])
			else if (stored) show(stored, false)
			writable = stored !== "locked"
			await follow()
			app.emit()
			app.unsaved = false
		},
	}
}

/**
 * Copies a link that is still being made. Safari allows clipboard writes only during the click, so the
 * pending text goes to the clipboard at once as a ClipboardItem. Failing that, the system share sheet,
 * and failing that the link itself, selected, to copy by hand.
 */
async function copy(url: Promise<string>) {
	try {
		if (typeof ClipboardItem === "undefined") await navigator.clipboard.writeText(await url)
		else {
			const text = url.then((u) => new Blob([u], { type: "text/plain" }))
			await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })])
		}
		return toast("Link copied")
	} catch {}
	let link: string
	try {
		link = await url
	} catch (e) {
		return toast(e instanceof Error && e.name === "ShareError" ? e.message : "Could not make the link.")
	}
	try {
		return await navigator.share({ url: link })
	} catch (e) {
		if (e instanceof Error && e.name === "AbortError") return
	}
	const field = h("input", {
		class: "link",
		value: link,
		readonly: true,
		"aria-label": "Link to this canvas",
	})
	toast(field, [["Done", () => {}]])
	field.select()
}
