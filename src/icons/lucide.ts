import type { IconEntry, IconSource } from "./index"

type Node = [string, Record<string, string | number>]
let icons: Map<string, Path2D> | undefined
let loading: Promise<void> | undefined

const kebab = (s: string) =>
	s
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
		.replace(/(?<![0-9])([a-zA-Z])([0-9])/g, "$1-$2")
		.toLowerCase()

/** Converts a Lucide icon (SVG elements on a 24×24 grid) into one Path2D. */
function toPath(nodes: Node[]): Path2D {
	const p = new Path2D()
	const n = (v: string | number | undefined) => Number(v ?? 0)
	for (const [tag, a] of nodes) {
		if (tag === "path") p.addPath(new Path2D(String(a.d)))
		else if (tag === "circle") {
			p.moveTo(n(a.cx) + n(a.r), n(a.cy))
			p.arc(n(a.cx), n(a.cy), n(a.r), 0, Math.PI * 2)
		} else if (tag === "ellipse") {
			p.moveTo(n(a.cx) + n(a.rx), n(a.cy))
			p.ellipse(n(a.cx), n(a.cy), n(a.rx), n(a.ry), 0, 0, Math.PI * 2)
		} else if (tag === "rect") p.roundRect(n(a.x), n(a.y), n(a.width), n(a.height), n(a.rx))
		else if (tag === "line") {
			p.moveTo(n(a.x1), n(a.y1))
			p.lineTo(n(a.x2), n(a.y2))
		} else if (tag === "polyline" || tag === "polygon") {
			const pts = String(a.points)
				.trim()
				.split(/[\s,]+/)
				.map(Number)
			p.moveTo(pts[0], pts[1])
			for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1])
			if (tag === "polygon") p.closePath()
		}
	}
	return p
}

/** Lucide line icons (ISC licence); stroked in the node's ink colour. */
export const lucide: IconSource = {
	id: "lucide",
	label: "Icons",
	load() {
		loading ??= import("lucide").then((m) => {
			icons = new Map()
			const seen = new Set<unknown>() // aliases share their icon: list each once
			for (const [name, nodes] of Object.entries(m.icons)) {
				if (seen.has(nodes)) continue
				seen.add(nodes)
				icons.set(kebab(name), toPath(nodes as unknown as Node[]))
			}
		})
		return loading
	},
	search(query, limit) {
		const q = query.trim().toLowerCase().replaceAll(" ", "-")
		const out: IconEntry[] = []
		for (const name of icons?.keys() ?? []) {
			if (q && !name.includes(q)) continue
			out.push({ ref: `lucide:${name}`, label: name.replaceAll("-", " ") })
			if (out.length >= limit) break
		}
		return out
	},
	draw(ctx, name, x, y, size, color) {
		if (!icons) return false
		const p = icons.get(name)
		if (!p) return true
		const k = size / 24
		ctx.save()
		ctx.translate(x - 12 * k, y - 12 * k)
		ctx.scale(k, k)
		ctx.strokeStyle = color
		ctx.lineWidth = 2
		ctx.lineCap = "round"
		ctx.lineJoin = "round"
		ctx.stroke(p)
		ctx.restore()
		return true
	},
}
