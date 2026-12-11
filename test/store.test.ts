import { get, set } from "idb-keyval"
import { expect, it, vi } from "vitest"
import { loadLocal } from "../src/store"

vi.mock("idb-keyval", () => ({ get: vi.fn(), set: vi.fn() }))

it("distinguishes a missing canvas from one that could not be read", async () => {
	vi.mocked(get).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("read failed"))
	expect(await loadLocal()).toEqual({ doc: null })
	expect(await loadLocal()).toEqual({ doc: null, problem: "locked" })
	expect(set).not.toHaveBeenCalled()
})

it("locks the slot when an unreadable canvas cannot be set aside", async () => {
	vi.mocked(get).mockResolvedValueOnce({ v: 99 })
	vi.mocked(set).mockRejectedValueOnce(new Error("quota exceeded"))
	expect(await loadLocal()).toEqual({ doc: null, problem: "locked" })
})
