import type { App } from "./app"
import type { Doc } from "./core/doc"
import { loadLocal, saveLocal } from "./store"
import { $ } from "./ui/dom"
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
 */
export function startSession(app: App) {
	let writable = false // false until loaded, and for good if the stored canvas could not be set aside
	let viewing = false
	let latest = 0 // only the newest URL change may apply its result
	const banner = $("banner")

	const save = () => {
		if (writable && !viewing) saveLocal(app.doc())
	}
	const show = (doc: Doc) => {
		app.replace(doc)
		app.history.clear()
		app.emit()
	}
	const clearHash = () => history.replaceState(null, "", location.pathname + location.search)
	const setViewing = (v: boolean) => {
		viewing = v
		banner.hidden = !v
	}
	const restore = async () => {
		setViewing(false)
		const own = await loadLocal()
		show(typeof own === "object" && own ? own : EMPTY)
	}

	async function follow() {
		const run = ++latest
		if (!isShareLink(location.hash)) {
			if (viewing) await restore()
			return
		}
		const doc = await (await sharing()).readShareLink(location.hash)
		if (run !== latest) return
		if (!doc) {
			clearHash()
			toast("This share link is broken or has expired.")
			if (viewing) await restore()
			return
		}
		save()
		setViewing(true)
		show(doc)
	}

	$("keep").onclick = () => {
		clearHash()
		setViewing(false)
		save()
		toast(writable ? "Kept. It replaced your previous canvas." : "Kept here, but it cannot be saved.")
	}
	$("back").onclick = () => {
		clearHash()
		restore()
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
			const own = await loadLocal()
			if (own === "locked")
				toast("Your saved canvas could not be read. It is left untouched; changes here are not saved.", [
					["OK", () => {}],
				])
			else if (own === "unreadable")
				toast("Your saved canvas could not be read. It was set aside; starting fresh.", [["OK", () => {}]])
			else if (own) show(own)
			writable = own !== "locked"
			await follow()
			app.emit()
		},
	}
}

/**
 * Copies a link that is still being made. Safari only allows clipboard writes during the click, so the
 * pending text is handed over at once where ClipboardItem accepts promises.
 */
async function copy(url: Promise<string>) {
	try {
		if (typeof ClipboardItem !== "undefined" && ClipboardItem.supports?.("text/plain")) {
			const blob = url.then((u) => new Blob([u], { type: "text/plain" }))
			await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })])
		} else await navigator.clipboard.writeText(await url)
		toast("Link copied")
	} catch (e) {
		const made = await url.then(
			(link) => ({ link }),
			(error: unknown) => ({ error }),
		)
		if ("link" in made && navigator.share) navigator.share({ url: made.link }).catch(() => {})
		else {
			const err = "error" in made ? made.error : e
			toast(err instanceof Error && err.message.endsWith(".") ? err.message : "Could not copy the link.")
		}
	}
}
