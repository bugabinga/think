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
	let viewing = "" // hash of the displayed snapshot, not one still loading
	let latest = 0
	const banner = $("banner")

	// other tabs of this canvas: each save is announced, and a tab with nothing unsaved follows it
	const tabs = new BroadcastChannel("think")
	let unkept = false
	// saves heard from other tabs, and how many of them this tab's canvas has caught up with
	let heard = 0
	let upTo = 0
	let pending: Promise<boolean> | undefined
	const save = () => {
		if (!writable || viewing || !(app.unsaved || app.viewMoved)) return pending
		if (!app.unsaved && heard > upTo) return pending // only a view: follow the newer canvas first
		pending = write()
		return pending
	}
	const write = async () => {
		const content = app.unsaved
		const moved = app.viewMoved
		app.unsaved = app.viewMoved = false
		// other tabs follow content; a view of this tab's own is nothing for them to reload
		const at = heard
		if (await saveLocal(app.doc())) {
			upTo = Math.max(upTo, at) // written over them
			if (content) tabs.postMessage("saved")
			return true
		}
		app.unsaved ||= content // tried again by the next save: leaving the page, or the next change
		app.viewMoved ||= moved
		if (unkept) return false
		unkept = true
		toast(
			"This browser is not keeping your canvas (private window or full storage). A share link keeps it.",
			[["OK", () => {}]],
		)
		return false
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
		const stored = await load()
		if (!stored) return
		const { doc } = stored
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
		if (app.ready) io(follow())
		dispatchEvent(new Event("think:heard")) // another tab's save, taken up: for whoever waits on it
	}
	let warned = false
	let unwarn = () => {}
	const show = (doc: Doc, hash = "") => {
		viewing = hash
		warned = false
		unwarn() // about the canvas being left
		banner.hidden = !hash
		app.replace(doc) // asleep: the layout stays exactly as it was left
		// whole, not as the sharer's screen framed it; a phone shows the gist rather than a smudge
		if (hash) app.showAll(innerWidth, innerHeight, undefined, phone() ? 0.6 : 0)
		app.awake = false
		app.history.clear()
		app.unsaved = app.viewMoved = false // just loaded: nothing of this tab's to save yet
		app.emit(false)
	}
	const clearHash = () => history.replaceState(null, "", location.pathname + location.search)
	/** Your own canvas, from a store that may not answer, as can happen: it is not waited for. */
	const load = async () => {
		const stored = await Promise.race([
			loadLocal(),
			new Promise<Stored>((done) => setTimeout(done, STORE_PATIENCE, { doc: null, problem: "stuck" })),
		])
		if (stored.problem === "stuck" || stored.problem === "locked") {
			writable = false // every read guards the same storage slot; only a reload unlocks it
			toast(
				stored.problem === "stuck"
					? "Your saved canvas is not answering. Reload to try again; changes here are not saved."
					: "Your saved canvas could not be read. It is left untouched; changes here are not saved.",
				[["OK", () => {}]],
			)
			return
		}
		return stored
	}
	const home = async (run: number) => {
		const hash = location.hash
		const got = await load()
		if (run !== latest || location.hash !== hash) return
		if (got) show(got.doc ?? EMPTY)
		else history.replaceState(null, "", viewing) // the shared canvas is still on screen
	}

	// Do not discard local edits (including edits during a write) until their write commits.
	async function enterShare(doc: Doc, hash: string, run: number, urlHash: string) {
		while (!viewing) {
			const writing = save()
			const kept = await writing
			if (run !== latest || location.hash !== urlHash) return false
			if (writing !== pending) continue
			if (kept === false || (!writable && app.unsaved)) {
				clearHash()
				toast("Your edits could not be saved. Staying on your canvas.")
				return false
			}
			if (!app.unsaved && !(writable && app.viewMoved && heard <= upTo)) break
		}
		if (location.hash !== hash) history.replaceState(null, "", hash)
		show(doc, hash)
		return true
	}

	async function followHash() {
		const hash = location.hash
		const run = ++latest // leaving a still-loading share cancels it, even before its banner appears
		if (!isShareLink(hash)) {
			if (viewing) await home(run)
			return
		}
		if (hash === viewing) return // a cancelled departure: keep edits and undo history
		let doc: Doc | null
		try {
			doc = await io(sharing().then((m) => m.readShareLink(hash)))
		} catch {
			// not now, not never: the link stays, to try again
			if (run === latest && location.hash === hash)
				toast("The shared canvas could not be loaded just now. Reload to try again.")
			return
		}
		if (run !== latest || location.hash !== hash) return
		if (doc) return enterShare(doc, hash, run, hash)
		clearHash()
		toast("This share link is broken or no longer available.")
		if (viewing) await home(run)
	}

	const keepButton = $<HTMLButtonElement>("keep")
	/** Keeps the shared canvas as yours; asks first (`sure` false) when that replaces one with nodes. */
	const keep = async (sure = false): Promise<unknown> => {
		const hash = location.hash
		if (!viewing || viewing !== hash) return
		const run = ++latest
		const got = await load()
		if (!got || run !== latest || hash !== location.hash) return
		if (!writable) return toast("Cannot keep this canvas. Reload to try again.")
		const previous = got.doc
		const n = previous?.nodes.length ?? 0
		if (n && !sure)
			return toast(`This replaces your own canvas (${n.toLocaleString()} node${n === 1 ? "" : "s"}).`, [
				["Replace mine", () => run === latest && keep(true)],
				["Cancel", () => {}],
			])
		const at = heard
		app.unsaved = app.viewMoved = false // later edits during the write still need their own save
		keepButton.disabled = true // a second Keep must not replace the undo base with our own write
		const kept = await saveLocal(app.doc())
		keepButton.disabled = false
		if (kept) {
			upTo = Math.max(upTo, at)
			tabs.postMessage("saved")
		}
		if (run !== latest || hash !== location.hash) return
		if (!kept) return toast("Could not keep this canvas. Its share link is unchanged.")
		clearHash()
		viewing = ""
		banner.hidden = true
		unwarn()
		save()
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
	keepButton.onclick = () => keep()
	$("back").onclick = async () => {
		const hash = viewing
		const urlHash = location.hash
		const run = ++latest
		const got = await load()
		if (!got || run !== latest || location.hash !== urlHash) return
		const edited = warned ? app.doc() : null // include edits made while the read was pending
		clearHash()
		show(got.doc ?? EMPTY)
		if (edited)
			toast(
				"Back to your canvas. Your changes to the shared one were not kept.",
				[
					[
						"Return to them",
						async () => {
							if (run !== latest) return
							if (await enterShare(edited, hash, ++latest, location.hash)) warned = true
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

	return {
		save,
		/** The layout came to rest: saved, unless another tab's newer save is on its way here. */
		settled() {
			if (heard > upTo && !app.unsaved) return
			app.unsaved = true
			save()
		},
		async start() {
			const stored = await load()
			writable = !!stored
			if (stored?.problem === "unreadable")
				toast("Your saved canvas could not be read. It was set aside; starting fresh.", [["OK", () => {}]])
			else if (stored?.doc) show(stored.doc)
			addEventListener("hashchange", followHash)
			app.ready = true // not waiting for a shared canvas: it shows over this one
			await followHash()
			if (heard > upTo && !viewing) await follow()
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
		if (e instanceof Error && e.name === "AbortError") return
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
