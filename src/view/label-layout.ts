// All geometry is in CSS pixels. Only the chosen fraction along a link and its side persist.
export type Box = { l: number; t: number; r: number; b: number }
type Obstacle =
	| { kind: "box"; box: Box }
	| { kind: "node"; x: number; y: number; r: number }
	| { kind: "ink"; ax: number; ay: number; bx: number; by: number; pad: number }

const CELL = 48
const BUCKET_LIMIT = 12
const INSET = 6
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const boxAt = (x: number, y: number, w: number, h: number): Box => ({
	l: x - w,
	t: y - h,
	r: x + w,
	b: y + h,
})

// Clip to an axis-aligned box, retaining fractions of the original segment even during a pan.
export function clip(
	ax: number,
	ay: number,
	bx: number,
	by: number,
	l: number,
	t: number,
	r: number,
	b: number,
) {
	if ((ax < l && bx < l) || (ax > r && bx > r) || (ay < t && by < t) || (ay > b && by > b)) return
	const dx = bx - ax
	const dy = by - ay
	const u = dx ? ((dx > 0 ? l : r) - ax) / dx : 0
	const v = dx ? ((dx > 0 ? r : l) - ax) / dx : 1
	const p = dy ? ((dy > 0 ? t : b) - ay) / dy : 0
	const q = dy ? ((dy > 0 ? b : t) - ay) / dy : 1
	const lo = Math.max(0, u, p)
	const hi = Math.min(1, v, q)
	if (lo <= hi) return [lo, hi] as const
}

class Grid {
	private cols: number
	private rows: number
	// A saturated tile blocks placement conservatively instead of growing its query cost with density.
	private tiles: (Obstacle[] | null | undefined)[] = []

	constructor(w: number, h: number) {
		this.cols = Math.max(1, Math.ceil(w / CELL))
		this.rows = Math.max(1, Math.ceil(h / CELL))
	}

	private cells(l: number, r: number, y: number, item: Obstacle) {
		l = Math.max(0, Math.floor(l / CELL))
		r = Math.min(this.cols - 1, Math.floor(r / CELL))
		for (let i = y * this.cols + l, end = y * this.cols + r; i <= end; i++) {
			const bucket = this.tiles[i]
			if (bucket === undefined) this.tiles[i] = [item]
			else if (bucket && bucket.length < BUCKET_LIMIT) bucket.push(item)
			else if (bucket) this.tiles[i] = null
		}
	}

	add({ l, t, r, b }: Box, item: Obstacle) {
		for (let y = Math.max(0, Math.floor(t / CELL)); y <= Math.min(this.rows - 1, Math.floor(b / CELL)); y++)
			this.cells(l, r, y, item)
	}

	ink(ax: number, ay: number, bx: number, by: number, pad: number) {
		if (ax > bx) {
			;[ax, ay, bx, by] = [bx, by, ax, ay]
		}
		const lo = Math.max(0, Math.floor((Math.min(ay, by) - pad) / CELL))
		const hi = Math.min(this.rows - 1, Math.floor((Math.max(ay, by) + pad) / CELL))
		if (lo > hi || bx + pad < 0 || ax - pad >= this.cols * CELL) return
		const item: Obstacle = { kind: "ink", ax, ay, bx, by, pad }
		if (ay === by) {
			for (let y = lo; y <= hi; y++) this.cells(ax - pad, bx + pad, y, item)
			return
		}
		const dy = by - ay
		const dx = bx - ax
		// Use only the columns where the stroke crosses each row, not its entire bounding box.
		for (let y = lo; y <= hi; y++) {
			const t = (y * CELL - pad - ay) / dy
			const b = ((y + 1) * CELL + pad - ay) / dy
			this.cells(
				ax + dx * Math.max(0, Math.min(t, b)) - pad,
				ax + dx * Math.min(1, Math.max(t, b)) + pad,
				y,
				item,
			)
		}
	}

	free({ l, t, r, b }: Box) {
		for (let y = Math.floor(t / CELL); y <= Math.min(this.rows - 1, Math.floor(b / CELL)); y++) {
			for (let x = Math.floor(l / CELL); x <= Math.min(this.cols - 1, Math.floor(r / CELL)); x++) {
				const bucket = this.tiles[y * this.cols + x]
				if (bucket === null) return false
				if (!bucket) continue
				for (const item of bucket) {
					if (item.kind === "box") {
						const o = item.box
						if (l <= o.r && r >= o.l && t <= o.b && b >= o.t) return false
					} else if (item.kind === "node") {
						const dx = Math.max(l - item.x, item.x - r, 0)
						const dy = Math.max(t - item.y, item.y - b, 0)
						if (dx * dx + dy * dy <= item.r * item.r) return false
					} else {
						const { ax, ay, bx, by, pad } = item
						if (clip(ax, ay, bx, by, l - pad, t - pad, r + pad, b + pad)) return false
					}
				}
			}
		}
		return true
	}
}

export type Segment = { ax: number; ay: number; bx: number; by: number; ar: number; br: number; pad: number }
export type Position = { at: number; side: number; lift: number; shift?: number }
export type Placement = Position & { x: number; y: number; ax: number; ay: number; box: Box }

const FRACTIONS = [0.5, 0.35, 0.65, 0.2, 0.8, 0.08, 0.92]
const CALLOUT_OFFSETS = [0, -1, 1, -2, 2]

export class LabelLayout {
	private scene: Grid
	private lines: Grid
	private labels: Grid

	constructor(
		private w: number,
		private h: number,
		private loadInk?: (layout: LabelLayout) => void,
	) {
		this.scene = new Grid(w, h)
		this.lines = new Grid(w, h)
		this.labels = new Grid(w, h)
	}

	node(x: number, y: number, r: number) {
		this.scene.add(boxAt(x, y, r, r), { kind: "node", x, y, r })
	}

	ink(ax: number, ay: number, bx: number, by: number, pad: number) {
		this.lines.ink(ax, ay, bx, by, pad)
	}

	far(box: Box) {
		this.scene.add(box, { kind: "box", box })
	}

	private clear(box: Box) {
		if (!this.scene.free(box)) return false
		// Crowded graphs can reject every label on nodes alone. Don't index thousands of lines then.
		if (this.loadInk) {
			this.loadInk(this)
			this.loadInk = undefined
		}
		return this.lines.free(box)
	}

	reserve(p: Placement, leader: boolean) {
		const { box, x, y, ax, ay } = p
		this.labels.add(box, { kind: "box", box })
		if (leader) this.labels.ink(ax, ay, x, y, 3)
	}

	place(
		s: Segment,
		visible: readonly [number, number],
		w: number,
		h: number,
		selected: boolean,
		old?: Position,
	): Placement | undefined {
		const { ax, ay, bx, by, ar, br, pad } = s
		const dx = bx - ax
		const dy = by - ay
		const d = Math.hypot(dx, dy)
		const nx = d ? dy / d : 0
		const ny = d ? -dx / d : -1
		const side = ny > 0 ? -1 : 1 // above first, regardless of link direction
		const reach = Math.abs(nx) * w + Math.abs(ny) * h + pad + 4
		const lo = Math.max(visible[0], d ? ar / d : 1)
		const hi = Math.min(visible[1], d ? 1 - br / d : 0)
		const normal = (at: number, side: number, lift: number) => {
			const dist = (reach + lift) * side
			const x = ax + dx * at + nx * dist
			const y = ay + dy * at + ny * dist
			const box = boxAt(x, y, w, h)
			if (
				box.l >= INSET &&
				box.t >= INSET &&
				box.r <= this.w - INSET &&
				box.b <= this.h - INSET &&
				this.labels.free(box) &&
				this.clear(box)
			)
				return { at, side, lift, x, y, ax: ax + dx * at, ay: ay + dy * at, box }
		}
		if (lo <= hi) {
			if (old && old.shift === undefined && old.at >= lo && old.at <= hi) {
				const p = normal(old.at, old.side, old.lift)
				if (p) return p
			}
			for (const f of FRACTIONS) {
				const at = lo + (hi - lo) * f
				const p = normal(at, side, 0) ?? normal(at, -side, 0)
				if (p) return p
			}
			// A wide title on a short link may need extra room above or below the endpoint rims.
			const at = (lo + hi) / 2
			const p = normal(at, side, 12) ?? normal(at, -side, 12)
			if (p) return p
		}
		if (!selected) return

		// No clear spot alongside the span. The opaque callout can cover crossing ink; prefer
		// avoiding nodes and names before falling back to the closest overlay.
		const mid = lo <= hi ? (lo + hi) / 2 : (visible[0] + visible[1]) / 2
		const fallback = (at: number, side: number, shift: number) => {
			const x = ax + dx * at
			const y = ay + dy * at
			const cx = clamp(x + shift * (w + 8), w + INSET, this.w - w - INSET)
			const cy = clamp(y - side * (h + 20), h + INSET, this.h - h - INSET)
			const box = boxAt(cx, cy, w, h)
			if (this.labels.free(box)) return { at, side, shift, lift: 0, x: cx, y: cy, ax: x, ay: y, box }
		}
		let overlay: Placement | undefined
		if (old?.shift !== undefined && old.at >= visible[0] && old.at <= visible[1]) {
			overlay = fallback(old.at, old.side, old.shift)
			if (overlay && this.scene.free(overlay.box)) return overlay
		}
		for (const shift of CALLOUT_OFFSETS) {
			for (const side of [1, -1]) {
				const p = fallback(mid, side, shift)
				if (!p) continue
				if (this.scene.free(p.box)) return p
				overlay ??= p
			}
		}
		return overlay
	}
}
