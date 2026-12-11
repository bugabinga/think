import { afterEach, describe, expect, it, vi } from "vitest"

const answer = vi.hoisted(() => ({ get: (): Promise<unknown> => new Promise(() => {}) }))
vi.mock("idb-keyval", () => ({ get: () => answer.get(), set: async () => {} }))
const { loadLocal } = await import("../src/store")

describe("loading the kept canvas", () => {
	afterEach(() => vi.useRealTimers())
	it("a store that never answers is taken as locked, so nothing is saved over it", async () => {
		vi.useFakeTimers()
		const got = loadLocal()
		await vi.advanceTimersByTimeAsync(3000)
		expect(await got).toEqual({ doc: null, problem: "locked" })
	})
	it("a store that fails is no store: the canvas works, unkept", async () => {
		answer.get = () => Promise.reject(new Error("private mode"))
		expect(await loadLocal()).toEqual({ doc: null })
	})
})
