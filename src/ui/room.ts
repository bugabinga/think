import { $, h, svg } from "./dom"
import { SHARE } from "./icons"
import { toast } from "./toast"

type Phase = "loading" | "synced" | "sending" | "offline" | "reconnecting" | "error"

const phaseText: Record<Phase, string> = {
	loading: "Loading live room",
	synced: "Synced",
	sending: "Sending edits",
	offline: "Offline",
	reconnecting: "Reconnecting",
	error: "Sync error",
}

const cloud = '<path d="M7 18a5 5 0 1 1 1.1-9.9 6 6 0 0 1 11.4 1.8A4.1 4.1 0 0 1 19 18Z"/>'
const marks: Record<Phase | "start" | "leave", string> = {
	start: `${cloud}<path d="M12 9v6m-3-3h6"/>`,
	leave: '<path d="M10 4H5v16h5m5-12 4 4-4 4m-6-4h10"/>',
	loading: cloud,
	synced: `${cloud}<path class="room-check" pathLength="1" d="m9 12 2 2 4-4"/>`,
	sending: `${cloud}<path class="room-send" d="M12 15V9m-2.5 2.5L12 9l2.5 2.5"/>`,
	offline:
		'<path d="M7 18a5 5 0 0 1-3.5-8.6M9 6.6a6 6 0 0 1 10.5 3.3A4.1 4.1 0 0 1 19 18h-1M7 18h6M3 3l18 18"/>',
	reconnecting: '<path class="room-arc" d="M20 12a8 8 0 1 1-8-8"/>',
	error: `${cloud}<path d="M12 9v3m0 2.5h.01"/>`,
}

const glyph = (mark: keyof typeof marks) =>
	svg(
		`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${marks[mark]}</svg>`,
	)

function dialog(id: string, title: string, body: HTMLElement, dismiss: string) {
	const close = h("button", { type: "submit", autofocus: true }, dismiss)
	const actions = h("form", { method: "dialog" }, close)
	body.id = `${id}-body`
	const el = h(
		"dialog",
		{ class: "room-dialog glass", "aria-labelledby": `${id}-title`, "aria-describedby": body.id },
		h("h2", { id: `${id}-title` }, title),
		body,
		actions,
	)
	// Escape and other dialog keys must not act on the canvas underneath.
	el.onkeydown = (e) => e.stopPropagation()
	return { el, actions }
}

let watchingMessages = false

/** Mount (or replace) room UI. The session owns callbacks and the server-acknowledged pending count. */
export function roomControls(options: {
	inRoom: boolean
	start: () => Promise<void>
	leave: () => void
	invite: () => Promise<void>
}): { status: (phase: Phase, pending: number, detail?: string) => void } {
	const root = $("room-controls")
	const messages = root.parentElement
	if (!watchingMessages && messages) {
		watchingMessages = true
		// The banner, finder and toast can change the clearance without a viewport resize.
		new ResizeObserver(([entry]) => {
			document.body.style.setProperty("--room-stack-height", `${entry.contentRect.height}px`)
		}).observe(messages)
	}
	const start = $<HTMLButtonElement>("room-launch")
	start.hidden = options.inRoom
	root.hidden = !options.inRoom
	$("room-start")?.remove()
	// Keep native dialog focus restoration intact; the canvas normally blurs clicked buttons.
	root.onclick = (e) => e.stopPropagation()

	const run = async (
		button: HTMLButtonElement,
		action: () => void | Promise<void>,
		failure: string,
		done?: string,
	) => {
		if (button.getAttribute("aria-disabled") === "true") return
		button.setAttribute("aria-disabled", "true")
		try {
			await action()
			if (done && button.isConnected) toast(done)
		} catch {
			// Callback errors can contain private invite URLs. Only show fixed copy.
			if (button.isConnected) toast(failure)
		} finally {
			button.removeAttribute("aria-disabled")
		}
	}

	if (!options.inRoom) {
		root.replaceChildren()
		start.replaceChildren(glyph("start"))
		const confirm = dialog(
			"room-start",
			"Start a live room?",
			h(
				"p",
				{},
				"This uploads a snapshot of your ideas, links, and notes. Anyone with the invite link can edit the room. Your layout stays on this device.",
			),
			"Cancel",
		)
		confirm.actions.append(
			h(
				"button",
				{
					type: "button",
					class: "room-primary",
					onclick: () => {
						confirm.el.close()
						void run(start, options.start, "Could not start a live room. Try again.")
					},
				},
				"Start live room",
			),
		)
		start.onclick = (e) => {
			e.stopPropagation()
			if (start.getAttribute("aria-disabled") !== "true") confirm.el.showModal()
		}
		confirm.el.onclick = (e) => e.stopPropagation()
		document.body.append(confirm.el)
		return { status: () => {} }
	}

	const count = h("span", { class: "room-pending", "aria-hidden": "true", hidden: true })
	const icon = glyph("loading")
	const details = h("p", { role: "status" })
	const info = dialog("room-status", "Live room status", details, "Done")
	const sync = h(
		"button",
		{ type: "button", "aria-haspopup": "dialog", onclick: () => info.el.showModal() },
		icon,
		count,
	)
	const live = h("span", { class: "room-announcement", role: "status" })
	const link = svg(SHARE)
	link.setAttribute("aria-hidden", "true")
	const invite = h("button", { type: "button", "aria-label": "Copy invite", title: "Copy invite" }, link)
	invite.onclick = () =>
		void run(
			invite,
			options.invite,
			"Copy the room address from your address bar to invite someone.",
			"Invite link copied.",
		)
	const leave = h(
		"button",
		{ type: "button", "aria-label": "Leave room", title: "Leave room" },
		glyph("leave"),
	)
	leave.onclick = () => void run(leave, options.leave, "Could not leave the live room. Try again.")
	root.replaceChildren(sync, invite, leave, live, info.el)

	let phase: Phase = "loading"
	let shown: Phase = "loading"
	let sendTimer = 0
	let label = ""
	const show = (next: Phase) => {
		if (next === shown) return
		shown = next
		sync.firstElementChild?.replaceWith(glyph(next))
	}
	const status = (next: Phase, pending: number, detail?: string) => {
		if (!sync.isConnected) return
		if (next !== phase) {
			clearTimeout(sendTimer)
			phase = next
			if (next === "sending") {
				if (shown === "reconnecting") show("loading") // stop the arc as soon as the attempt ends
				sendTimer = window.setTimeout(() => show("sending"), 180)
			} else show(next)
		}
		count.hidden = pending === 0
		count.textContent = pending ? String(pending) : ""
		const safeDetail = detail?.replace(/[0-9a-f]{32}/gi, "[redacted]")
		const message = `Live room: ${phaseText[next]}. ${pending} pending edit${pending === 1 ? "" : "s"}.${safeDetail ? ` ${safeDetail}` : ""}`
		if (message === label) return
		label = message
		sync.setAttribute("aria-label", message)
		sync.title = details.textContent = live.textContent = message
	}
	status("loading", 0)
	return { status }
}
