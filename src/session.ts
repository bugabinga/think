import type { App } from "./app"
import type { Doc } from "./core/doc"
import { io } from "./io"
import { loadLocal, type Stored, saveLocal } from "./store"
import { SAVE_DELAY, STORE_PATIENCE, VIEW_SAVE_EVERY } from "./timing"

import { $, h, phone } from "./ui/dom"
import { toast } from "./ui/toast"

const EMPTY: Doc = { v: 1, nodes: [], links: [] }
/** Whether the URL carries a shared canvas: inline (#c=) or stored by the server (#s=). */
const isShareLink = (hash: string) => /^#[cs]=/.test(hash)
/** Whether two canvases hold the same nodes and links, whatever their view. */
const sameContent = (a: Doc, b: Doc) =>
	JSON.stringify([a.nodes, a.links]) === JSON.stringify([b.nodes, b.links])
/** Sharing needs compression: loaded only when a link is made or opened. */
const sharing = () => io(import("./share"))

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
	// saves heard from other tabs, and how many of them this tab's canvas has caught up with
	let heard = 0
	let upTo = 0
	const save = async () => {
		if (!writable || viewing || !(app.unsaved || app.viewMoved)) return
		if (!app.unsaved && heard > upTo) return // only a view, on a canvas another tab saved anew: follow first
		const content = app.unsaved
		app.unsaved = app.viewMoved = false
		// other tabs follow content; a view of this tab's own is nothing for them to reload
		const at = heard
		if (await saveLocal(app.doc())) {
			upTo = Math.max(upTo, at) // written over them
			return content && tabs.postMessage("saved")
		}
		app.unsaved ||= content // tried again by the next save: leaving the page, or the next change
		if (unkept) return // said once: every later save fails the same way
		unkept = true
		toast(
			"This browser is not keeping your canvas (private window or full storage). A share link keeps it.",
			[["OK", () => {}]],
		)
	}
	// a tab with unsaved content keeps it, and its next save wins; one whose view only moved follows
	let missed = false // a save announced mid-gesture: followed once it ends, if it changed nothing here
	const follow = async () => {
		const busy = () => {
			missed = app.dragging
			return viewing || app.unsaved || app.dragging
		}
		if (busy()) return
		const run = latest // not a step of its own: a share link opening meanwhile must not be cancelled
		const at = heard
		const { doc } = await load()
		if (run === latest) upTo = Math.max(upTo, at)
		if (!doc || run !== latest || busy() || sameContent(doc, app.doc())) return
		// keeps this tab's view and selection; the layout stays as saved, for the other tab to settle:
		// settling here too would save, and the two tabs would follow each other forever
		app.replace(doc, true)
		app.awake = false
		app.history.clear()
		app.emit(false)
	}
	tabs.onmessage = () => {
		heard++
		io(follow())
		dispatchEvent(new Event("think:heard")) // another tab's save, taken up: for whoever waits on it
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
	/** Your own canvas, from a store that may not answer, as can happen: it is not waited for. */
	const load = () =>
		Promise.race([
			loadLocal(),
			new Promise<Stored>((done) => setTimeout(done, STORE_PATIENCE, { doc: null, problem: "stuck" })),
		])
	const stuck = () =>
		toast("Your saved canvas is not answering. Reload to try again; changes here are not saved.", [
			["OK", () => {}],
		])
	/** Loads your own canvas; undefined if this step was overtaken by a newer one, or the store is stuck. */
	const own = async () => {
		const run = ++latest
		const stored = await load()
		if (run !== latest) return
		if (stored.problem !== "stuck") return stored
		writable = false // nor written to, over what it holds
		stuck()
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
		let doc: Doc | null
		try {
			doc = await io(sharing().then((m) => m.readShareLink(location.hash)))
		} catch {
			// not now, not never: the link stays, to try again
			if (run === latest) toast("The shared canvas could not be loaded just now. Reload to try again.")
			return
		}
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
		const got = await own()
		if (!got) return // still on the shared canvas, and its link
		clearHash()
		show(got.doc ?? EMPTY, false)
		if (edited)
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
		io(copy(io(sharing().then((m) => m.shareLink(doc)))))
	}

	let saveTimer = 0
	app.listen(() => {
		if (missed && !app.dragging) follow()
		clearTimeout(saveTimer)
		saveTimer = window.setTimeout(save, SAVE_DELAY)
		// the first change to a shared canvas: say where it goes
		if (viewing && !warned && app.history.canUndo) {
			warned = true
			unwarn = toast("Changes to a shared canvas are not saved unless you keep it (above).", [], 8000)
		}
	})
	// a view moved and left alone is saved too
	setInterval(() => app.viewMoved && !app.dragging && save(), VIEW_SAVE_EVERY)
	addEventListener("pagehide", save)
	document.addEventListener("visibilitychange", () => document.hidden && save())
	addEventListener("hashchange", followHash)

	return {
		save,
		/** The layout came to rest: saved, unless another tab's newer save is on its way here. */
		settled() {
			if (heard > upTo && !app.unsaved) return
			app.unsaved = true
			save()
		},
		async start() {
			const run = ++latest
			const stored = await load()
			// whatever opens meanwhile: this is what the store allows
			writable = stored.problem !== "locked" && stored.problem !== "stuck"
			if (stored.problem === "stuck") stuck()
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
