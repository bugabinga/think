import type { App } from "./app"

/** Keyboard navigation: where a new node goes, and which node an arrow key moves to. */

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

/** Brings node `i` into a `w`×`h` view, clear of its edges, if it is not there yet. */
export function reveal(app: App, w: number, h: number, i: number) {
	const { g, view } = app
	const mx = (w / 2 - 80) / view.z
	const my = (h / 2 - 100) / view.z
	if (Math.abs(g.x[i] - view.x) > mx || Math.abs(g.y[i] - view.y) > my) {
		view.x = g.x[i]
		view.y = g.y[i]
		app.moved()
	}
}
