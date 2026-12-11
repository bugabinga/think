import { type App, SAFE } from "./app"
import { clampZoom } from "./core/doc"
import { deleteSelected } from "./ui/toast"

/** The keyboard's commands on the canvas: placing, naming, moving between and linking nodes, undo. */

/** What a key command may ask of the pointer side: it owns the screen and the naming. */
export interface KeyHost {
	w: number
	h: number
	/** A new node at (x, y); -1 if there is no room. */
	place(x: number, y: number): number
	name(node: number, text?: string): void
	open(node: number): void
	find(): void
	help(): void
}

/** Runs the command for a key on the canvas; false if the key means nothing here. */
export function keyCommand(app: App, ev: KeyboardEvent, host: KeyHost): boolean {
	const k = ev.key.toLowerCase()
	const mod = ev.metaKey || ev.ctrlKey
	const one =
		app.selNodes.size === 1 && !app.selLinks.size ? (app.selNodes.values().next().value as number) : -1
	const printable = ev.key.length === 1 && ev.key !== " " && !mod && !ev.altKey
	if (one >= 0 && printable && !app.g.title[one]) {
		reveal(app, host.w, host.h, one) // typing on an untitled node names it, even a name starting with N
		host.name(one, ev.key)
	} else if (k === "n" && printable) {
		const i = host.place(...freeSpot(app))
		if (i >= 0) host.name(i)
	} else if (one >= 0 && ev.key === "F2") {
		reveal(app, host.w, host.h, one) // rename in place
		host.name(one)
	} else if (one >= 0 && ev.key === "Enter") host.open(one)
	else if ((mod && k === "f") || (k === "/" && !mod)) host.find()
	else if (ev.key === "?" && !mod) host.help()
	else if (mod && k === "z") ev.shiftKey ? app.redo() : app.undo()
	else if (mod && k === "y") app.redo()
	else if (mod && k === "a") {
		const all: number[] = []
		for (let i = 0; i < app.g.nodeEnd; i++) if (app.g.alive(i)) all.push(i)
		app.select(all)
	} else if (k === "delete" || k === "backspace") deleteSelected(app)
	else if (ev.altKey)
		return false // Alt+arrows are the browser's back and forward
	else if (k === "home") app.showAll(host.w, host.h)
	else if ((ev.key === "+" || ev.key === "=" || ev.key === "-" || ev.key === "0") && !mod) {
		app.view.z = ev.key === "0" ? 1 : clampZoom(app.view.z * (ev.key === "-" ? 0.8 : 1.25)) // about the middle
		app.moved()
	} else if (k.startsWith("arrow") && !mod) step(app, host.w, host.h, k.slice(5) as Dir, ev.shiftKey)
	else if (k === "l" && !mod && app.selNodes.size > 1) {
		const sel = [...app.selNodes] // linked to the node selected last
		app.link(sel, sel.pop() as number)
	} else return false
	return true
}

export type Dir = "left" | "right" | "up" | "down"

/** A place near the middle of the screen where a new node overlaps none. */
export function freeSpot(app: App): [number, number] {
	const { g, view } = app
	for (let k = 0; ; k++) {
		// a spiral outward from the centre, keeping clear of nodes: a new one pushes nothing aside
		const a = k * 2.4
		const x = view.x + Math.cos(a) * 40 * Math.sqrt(k)
		const y = view.y + Math.sin(a) * 40 * Math.sqrt(k)
		let free = true
		for (let i = 0; i < g.nodeEnd && free; i++)
			if (g.alive(i) && Math.abs(g.x[i] - x) < g.hw[i] + 90 && Math.abs(g.y[i] - y) < g.hh[i] + 90)
				free = false
		if (free || k > 400) return [x, y]
	}
}

/** Moves the selection to the nearest node in a direction (`extend`: adds it), and keeps it in view. */
export function step(app: App, w: number, h: number, dir: Dir, extend = false) {
	const { g, view } = app
	const [dx, dy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir]
	const from = [...app.selNodes].pop() // the node selected last: where the keyboard is
	const fx = from === undefined ? view.x : g.x[from]
	const fy = from === undefined ? view.y : g.y[from]
	let best = -1
	let bs = Infinity
	for (let i = 0; i < g.nodeEnd; i++) {
		if (!g.alive(i) || i === from || (extend && app.selNodes.has(i))) continue
		const along = (g.x[i] - fx) * dx + (g.y[i] - fy) * dy
		const across = Math.abs((g.x[i] - fx) * dy - (g.y[i] - fy) * dx)
		if (from !== undefined && along <= 0) continue
		const score = Math.abs(along) + 2 * across
		if (score < bs) {
			bs = score
			best = i
		}
	}
	if (best < 0) return
	if (extend)
		app.extend(best) // added last: the next step goes on from it
	else app.select([best])
	reveal(app, w, h, best)
}

/** Brings node `i` into a `w`×`h` view, all of it clear of its edges, if it is not there yet. */
export function reveal(app: App, w: number, h: number, i: number) {
	const { g, view } = app
	const mx = (w / 2 - SAFE[0]) / view.z - g.hw[i]
	const my = (h / 2 - SAFE[1]) / view.z - g.hh[i]
	if (Math.abs(g.x[i] - view.x) > mx || Math.abs(g.y[i] - view.y) > my) {
		view.x = g.x[i]
		view.y = g.y[i]
		app.moved()
	}
}
