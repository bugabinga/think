/** Hit testing and spacing on the canvas: points, segments and node outlines. */
import type { Graph } from "./graph"

/** Distance from a point to a segment. */
export function toSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
	const dx = bx - ax
	const dy = by - ay
	const l = dx * dx + dy * dy
	let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0
	t = Math.max(0, Math.min(1, t))
	return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}

/** Distance from a point to a node's outline (negative inside). Nodes are stadiums: circles stretched wide. */
export function toNode(g: Graph, i: number, x: number, y: number) {
	const flat = g.hw[i] - g.hh[i]
	return toSegment(x, y, g.x[i] - flat, g.y[i], g.x[i] + flat, g.y[i]) - g.hh[i]
}

/** Gap between two nodes' outlines, approximating both as stadiums. */
export function gap(g: Graph, i: number, j: number) {
	const fi = g.hw[i] - g.hh[i]
	const fj = g.hw[j] - g.hh[j]
	// closest x on each node's centre segment to the other node
	const xi = Math.max(g.x[i] - fi, Math.min(g.x[i] + fi, g.x[j]))
	const xj = Math.max(g.x[j] - fj, Math.min(g.x[j] + fj, xi))
	return Math.max(0, Math.hypot(xi - xj, g.y[i] - g.y[j]) - g.hh[i] - g.hh[j])
}

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
	(bx - ax) * (cy - ay) - (by - ay) * (cx - ax)

/** Whether segment 1-2 crosses or touches segment 3-4 (collinear overlap ignored). */
export function segmentsMeet(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	x3: number,
	y3: number,
	x4: number,
	y4: number,
) {
	const d1 = cross(x3, y3, x4, y4, x1, y1)
	const d2 = cross(x3, y3, x4, y4, x2, y2)
	const d3 = cross(x1, y1, x2, y2, x3, y3)
	const d4 = cross(x1, y1, x2, y2, x4, y4)
	if (d1 === 0 && d2 === 0) return false
	return d1 * d2 <= 0 && d3 * d4 <= 0
}
