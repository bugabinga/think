import type { Graph } from "../src/core/graph"

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
	(bx - ax) * (cy - ay) - (by - ay) * (cx - ax)

/** Layout quality: link crossings, nodes lying on links they don't belong to, overlapping nodes. */
export function metrics(g: Graph) {
	const { x, y } = g
	const L: number[] = []
	for (let e = 0; e < g.linkEnd; e++) if (g.linkAlive[e]) L.push(e)
	let crossings = 0
	for (let i = 0; i < L.length; i++)
		for (let j = i + 1; j < L.length; j++) {
			const [a, b, c, d] = [g.a[L[i]], g.b[L[i]], g.a[L[j]], g.b[L[j]]]
			if (a === c || a === d || b === c || b === d) continue
			const d1 = cross(x[c], y[c], x[d], y[d], x[a], y[a])
			const d2 = cross(x[c], y[c], x[d], y[d], x[b], y[b])
			const d3 = cross(x[a], y[a], x[b], y[b], x[c], y[c])
			const d4 = cross(x[a], y[a], x[b], y[b], x[d], y[d])
			if (d1 * d2 < 0 && d3 * d4 < 0) crossings++
		}
	let onLink = 0
	for (const e of L) {
		const a = g.a[e]
		const b = g.b[e]
		const vx = x[b] - x[a]
		const vy = y[b] - y[a]
		const l2 = vx * vx + vy * vy
		for (let j = 0; j < g.nodeEnd; j++) {
			if (!g.alive(j) || j === a || j === b) continue
			const t = ((x[j] - x[a]) * vx + (y[j] - y[a]) * vy) / l2
			if (t > 0.02 && t < 0.98 && Math.hypot(x[j] - x[a] - t * vx, y[j] - y[a] - t * vy) < 28) onLink++
		}
	}
	let overlap = 0
	for (let i = 0; i < g.nodeEnd; i++)
		for (let j = i + 1; j < g.nodeEnd; j++)
			if (g.alive(i) && g.alive(j) && Math.hypot(x[i] - x[j], y[i] - y[j]) < g.radius(i) + g.radius(j))
				overlap++
	return { crossings, onLink, overlap }
}
