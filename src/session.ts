import type { App } from "./app"
import type { Doc } from "./core/doc"
import { loadLocal, type Stored, saveLocal } from "./store"

import { $, h, phone } from "./ui/dom"
import { toast } from "./ui/toast"

/** How long (ms) the saved canvas may take to load before the store counts as stuck. */
const PATIENCE = 3000

const EMPTY: Doc = { v: 1, nodes: [], links: [] }
/** Whether the URL carries a shared canvas: inline (#c=) or stored by the server (#s=). */
const isShareLink = (hash: string) => /^#[cs]=/.test(hash)
/** Whether two canvases hold the same nodes and links, whatever their view. */
const sameContent = (a: Doc, b: Doc) =>
	JSON.stringify([a.nodes, a.links]) === JSON.stringify([b.nodes, b.links])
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
	let unkept = false
	const save = async () => {
		if (!writable || viewing || !(app.unsaved || app.viewMoved)) return
		const content = app.unsaved
		app.unsaved = app.viewMoved = false
		// other tabs follow content; a view of this tab's own is nothing for them to reload
		if (await saveLocal(app.doc())) content && tabs.postMessage("saved")
		else if (!unkept) {
			unkept = true // said once: every later save fails the same way
			toast(
				"This browser is not keeping your canvas (private window or full storage). A share link keeps it.",
				[["OK", () => {}]],
			)
		}
	}
	// a tab with unsaved content keeps it, and its next save wins; one whose view only moved follows
	tabs.onmessage = async () => {
		if (viewing || app.unsaved || app.dragging) return
		const run = latest // not a step of its own: a share link opening meanwhile must not be cancelled
		const { doc } = await loadLocal()
		if (!doc || run !== latest || viewing || app.unsaved || sameContent(doc, app.doc())) return
		// keeps this tab's view and selection; the layout stays as saved, for the other tab to settle:
		// settling here too would save, and the two tabs would follow each other forever
		app.replace(doc, true)
		app.awake = false
		app.history.clear()
		app.emit(false)
	}
	let warned = false
	let unwarn = () => {}
	const show = (doc: Doc, shared: boolean) => {
		viewing = shared
		warned = false
		unwarn() // about the canvas being left
		banner.hidden = !shared
		app.replace(doc) // asleep: the layout stays exactly as it was left
		// whole, not as the sharer's screen framed it; a phone shows the gist rather than a smudge
		if (shared) app.showAll(innerWidth, innerHeight, undefined, phone() ? 0.6 : 0)
		app.awake = false
		app.history.clear()
		app.unsaved = app.viewMoved = false // just loaded: nothing of this tab's to save yet
		app.emit(false)
	}
	const clearHash = () => history.replaceState(null, "", location.pathname + location.search)
	/** Loads your own canvas; undefined if this step was overtaken by a newer one. */
	const own = async () => {
		const run = ++latest
		const stored = await loadLocal()
		return run === latest ? stored : undefined
	}
	const home = async () => {
		const got = await own()
		if (got) show(got.doc ?? EMPTY, false)
	}

	async function followHash() {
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

	/** Keeps the shared canvas as yours; asks first (`sure` false) when that replaces one with nodes. */
	const keep = async (sure = false): Promise<unknown> => {
		const got = await own()
		if (!got || !viewing) return
		const previous = got.doc
		const n = previous?.nodes.length ?? 0
		if (n && !sure)
			return toast(`This replaces your own canvas (${n.toLocaleString()} node${n === 1 ? "" : "s"}).`, [
				["Replace mine", () => keep(true)],
				["Cancel", () => {}],
			])
		clearHash()
		viewing = false
		banner.hidden = true
		unwarn()
		app.unsaved = true
		save()
		if (!writable) return toast("Kept here, but it cannot be saved.")
		if (!previous?.nodes.length) return toast("Kept as your canvas.")
		// your previous canvas stays in reach for as long as this tab is open: past the oldest undo step,
		// or at once from the toast, as a step of its own
		app.base(previous)
		app.emit(false)
		toast(
			"Kept. Your previous canvas is the oldest undo step.",
			[["Bring it back", () => app.open(previous)]],
			8000,
		)
	}
	$("keep").onclick = () => keep()
	$("back").onclick = async () => {
		const edited = warned ? app.doc() : null // changes to the shared canvas, never saved
		const hash = location.hash
		clearHash()
		await home()
		if (edited && !viewing)
			toast(
				"Back to your canvas. Your changes to the shared one were not kept.",
				[
					[
						"Return to them",
						() => {
							save() // your own canvas first: it is being left again
							++latest // overtakes any step still loading
							history.replaceState(null, "", hash)
							show(edited, true)
							warned = true // already said
						},
					],
				],
				8000,
			)
	}
	$("share").onclick = () => {
		const doc = app.doc()
		copy(sharing().then((m) => m.shareLink(doc)))
	}

	let saveTimer = 0
	app.listen(() => {
		clearTimeout(saveTimer)
		saveTimer = window.setTimeout(save, 400)
		// the first change to a shared canvas: say where it goes
		if (viewing && !warned && app.history.canUndo) {
			warned = true
			unwarn = toast("Changes to a shared canvas are not saved unless you keep it (above).", [], 8000)
		}
	})
	// a view moved and left alone is saved too
	setInterval(() => app.viewMoved && !app.dragging && save(), 1500)
	addEventListener("pagehide", save)
	document.addEventListener("visibilitychange", () => document.hidden && save())
	addEventListener("hashchange", followHash)

	return {
		save,
		async start() {
			const run = ++latest
			// a store that does not answer, as can happen, is not waited for; nor written to, over what it holds
			const stuck = new Promise<Stored>((done) => setTimeout(done, PATIENCE, { doc: null, problem: "stuck" }))
			const stored = await Promise.race([loadLocal(), stuck])
			// whatever opens meanwhile: this is what the store allows
			writable = stored.problem !== "locked" && stored.problem !== "stuck"
			if (stored.problem === "stuck")
				toast("Your saved canvas is not answering. Reload to try again; changes here are not saved.", [
					["OK", () => {}],
				])
			else if (stored.problem === "locked")
				toast("Your saved canvas could not be read. It is left untouched; changes here are not saved.", [
					["OK", () => {}],
				])
			else if (stored.problem === "unreadable")
				toast("Your saved canvas could not be read. It was set aside; starting fresh.", [["OK", () => {}]])
			else if (stored.doc && run === latest) show(stored.doc, false)
			app.ready = true // not waiting for a shared canvas: it shows over this one
			await followHash()
			app.emit(false)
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
