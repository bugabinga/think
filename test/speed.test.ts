import { describe, expect, it } from "vitest"
import { speed, type Trail } from "../src/speed"

/** Samples a pointer path every `dt` ms from t0 to t1, as pointer events and frames would. */
function sample(trail: Trail, path: (t: number) => number, t0: number, t1: number, dt: number) {
	let v = 0
	for (let t = t0; t <= t1; t += dt) {
		trail.push({ t, x: path(t), y: 0 })
		v = speed(trail, t)
	}
	return v
}

describe("pointer speed", () => {
	it("reads a steady drag", () => {
		const v = sample([], (t) => t, 0, 500, 8) // 1000 px/s
		expect(v).toBeGreaterThan(900)
		expect(v).toBeLessThan(1100)
	})
	it("falls to 0 once the pointer rests", () => {
		const tr: Trail = []
		sample(tr, (t) => t * 5, 0, 200, 8)
		expect(sample(tr, () => 1000, 216, 400, 16)).toBe(0)
	})
	it("reads a flick after a long rest at full speed", () => {
		const tr: Trail = []
		sample(tr, () => 0, 0, 1000, 16)
		const v = sample(tr, (t) => (t - 1000) * 4, 1008, 1080, 8) // 4000 px/s for 72 ms
		expect(v).toBeGreaterThan(3000)
	})
})
