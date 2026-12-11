import { io } from "../io"
import { type IconSource, rank } from "./source"

type Node = [string, Record<string, string | number>]
/** Icon elements by kebab-case name; each becomes a Path2D the first time it is drawn. */
let icons: Map<string, Node[]> | undefined
const paths = new Map<string, Path2D>()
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
		loading ??= io(import("lucide")).then((m) => {
			icons = new Map()
			for (const [name, nodes] of Object.entries(m.icons)) icons.set(kebab(name), nodes as unknown as Node[])
		})
		loading.catch(() => {
			loading = undefined // failed (offline): try again next time
		})
		return loading
	},
	search(query, limit) {
		const q = query.trim().toLowerCase().replaceAll(" ", "-")
		return rank([...(icons?.keys() ?? [])], q, (name) => name, limit).map((name) => ({
			ref: `lucide:${name}`,
			label: name.replaceAll("-", " "),
		}))
	},
	draw(ctx, name, x, y, size, color) {
		if (!icons) return false
		let p = paths.get(name)
		if (!p) {
			const nodes = icons.get(name)
			if (!nodes) return true
			p = toPath(nodes)
			paths.set(name, p)
		}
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
