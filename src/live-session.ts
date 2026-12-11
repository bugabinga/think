import type { App } from "./app"
import { RoomModel } from "./room-model"
import { createRoom, startRoomSync } from "./room-sync"
import { $ } from "./ui/dom"
import { roomControls } from "./ui/room"

const layoutKey = (token: string) => `think-room-entry:${token}`

/** A different document, not a hash-only transition: private storage and room autosave never coexist. */
export async function hostRoom(app: App, save: () => Promise<boolean> | undefined) {
	if (!app.ready || app.dragging) throw new Error("Canvas not ready")
	if ((await save()) === false) throw new Error("Private canvas could not be saved")
	const model = new RoomModel(app)
	const snapshot = model.seed()
	const layout = model.local()
	const token = await createRoom(snapshot)
	try {
		sessionStorage.setItem(layoutKey(token), JSON.stringify(layout))
	} catch {
		/* Joining still works without the starter's layout. */
	}
	if ((await save()) === false) throw new Error("Private canvas could not be saved")
	const url = new URL(location.href)
	url.searchParams.set("live", "1")
	url.hash = `r=${token}`
	location.assign(url)
}

export function liveSession(app: App, token: string, busy: () => boolean) {
	const model = new RoomModel(app)
	let applying = false
	let sync: ReturnType<typeof startRoomSync> | undefined
	let pending = 0
	let persistentError = false
	const controls = roomControls({
		inRoom: true,
		start: async () => {},
		leave: () => {
			if (
				(pending || persistentError) &&
				!window.confirm("Some room changes may not have reached the server. Leave this room anyway?")
			)
				return
			const url = new URL(location.href)
			url.hash = ""
			url.searchParams.delete("live")
			location.assign(url)
		},
		invite: () => navigator.clipboard.writeText(location.href),
	})
	$("share").hidden = true // Copy invite is the room action; snapshots belong to the private session.
	let edited = false
	const capture = () => {
		if (!edited || !sync || !app.ready || applying || busy()) return
		edited = false
		const ops = model.capture()
		if (ops.length) sync.enqueue(ops)
	}
	app.listen((_, content) => {
		if (!content || applying || !app.ready) return
		edited = true
		capture()
	})
	// Presses, blades and drags may emit before the gesture commits or cancels.
	for (const event of ["pointerup", "pointercancel", "keyup"]) addEventListener(event, capture)
	const saveLayout = () => {
		if (app.ready && !busy()) sync?.saveLocal()
	}
	addEventListener("pagehide", saveLayout)
	addEventListener("visibilitychange", () => {
		if (document.hidden) saveLayout()
	})
	addEventListener("hashchange", () => location.reload())
	return {
		settled: saveLayout,
		start() {
			try {
				const layout = sessionStorage.getItem(layoutKey(token))
				if (layout) {
					model.restoreLocal(JSON.parse(layout))
					sessionStorage.removeItem(layoutKey(token))
				}
			} catch {
				/* No local positions available. */
			}
			sync = startRoomSync(token, {
				local: () => model.local(),
				restoreLocal: (value) => model.restoreLocal(value),
				busy,
				apply(state, edits) {
					applying = true
					try {
						model.apply(state, edits)
					} finally {
						applying = false
					}
				},
				status(phase, count, detail) {
					pending = count
					persistentError = phase === "error"
					controls.status(phase, count, detail)
				},
				ready() {
					app.ready = true
					app.emit(false)
				},
			})
		},
	}
}
