import assert from "node:assert/strict"
import { expect, test } from "vitest"
import { clip, LabelLayout, type Segment } from "../src/view/label-layout"

const span: Segment = { ax: 42, ay: 120, bx: 558, by: 120, ar: 30, br: 30, pad: 3 }
const whole = [0, 1] as const
function defined<T>(value: T | undefined): T {
	assert(value !== undefined, "expected a visible placement")
	return value
}

const place = (layout: LabelLayout, segment = span) => layout.place(segment, whole, 43, 10, false)

test("tries both sides and moves along the link, then keeps a valid previous position", () => {
	const clear = new LabelLayout(600, 240)
	const preferred = defined(place(clear))
	const crowded = new LabelLayout(600, 240)
	crowded.node(preferred.x, preferred.y - 20, 32)
	const alternate = defined(place(crowded))
	expect(alternate.x).toBe(preferred.x)
	expect(alternate.y).toBeGreaterThan(span.ay)
	crowded.ink(300, span.ay, 300, 240, 2)
	const moved = defined(place(crowded))
	expect(moved.box.r < 298 || moved.box.l > 302).toBe(true)

	const pan = { ...span, ax: span.ax + 9, bx: span.bx + 9 }
	const kept = defined(clear.place(pan, whole, 43, 10, false, moved))
	expect(kept.x).toBeCloseTo(moved.x + 9)
	expect(kept.y).toBe(moved.y)
	clear.far(kept.box)
	expect(clear.place(pan, whole, 43, 10, false, moved)?.box).not.toEqual(kept.box)
})

test("packs the visible part, not the midpoint or the link's bounding rectangle", () => {
	const segment = { ...span, ax: -2400, bx: 400 }
	const visible = defined(clip(segment.ax, segment.ay, segment.bx, segment.by, 0, 0, 600, 240))
	const layout = new LabelLayout(600, 240)
	layout.ink(50, 0, 550, 210, 2) // bounding rectangle covers the label, diagonal ink does not
	const placed = defined(layout.place(segment, visible, 36, 10, false))
	expect(placed.box.l).toBeGreaterThan(0)
	expect(placed.ax).toBeGreaterThan(0)
	expect(placed.ax).toBeLessThan(400)
	expect(clip(-250, 210, 80, 550, 0, 0, 600, 240)).toBeUndefined()
})

test("crowding hides ordinary labels; a selected callout stays on-screen and reserves space", () => {
	let indexedInk = false
	const layout = new LabelLayout(600, 240, () => {
		indexedInk = true
	})
	for (let x = 25; x < 600; x += 50) layout.node(x, 120, 74)
	expect(place(layout)).toBeUndefined()
	const primary = defined(layout.place(span, whole, 78, 13, true))
	expect(primary.ay).toBe(span.ay)
	expect(primary.box.l).toBeGreaterThan(0)
	expect(primary.box.r).toBeLessThan(600)
	expect(primary.box.b < primary.ay || primary.box.t > primary.ay).toBe(true)
	layout.reserve(primary, true)
	const secondary = defined(layout.place(span, whole, 78, 13, true))
	expect(indexedInk).toBe(false)
	expect(
		secondary.box.b < primary.box.t ||
			secondary.box.t > primary.box.b ||
			secondary.box.r < primary.box.l ||
			secondary.box.l > primary.box.r,
	).toBe(true)
})
