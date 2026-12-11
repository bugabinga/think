import { describe, expect, it, vi } from "vitest"

vi.mock("idb-keyval", () => ({ get: () => Promise.reject(new Error("private mode")), set: async () => {} }))
const { loadLocal } = await import("../src/store")

describe("loading the kept canvas", () => {
	it("a store that fails is no store: the canvas works, unkept", async () => {
		expect(await loadLocal()).toEqual({ doc: null })
	})
})
