import { deflateSync } from "fflate"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { load, toDoc } from "../src/core/doc"
import { Graph } from "../src/core/graph"
import { readShareLink, shareLink, unpack } from "../src/share"
import { generate } from "./gen"

describe("shared snapshots", () => {
	beforeEach(() => vi.stubGlobal("location", new URL("https://think.test/")))
	afterEach(() => vi.unstubAllGlobals())

	it("round-trips a canvas through its share link", async () => {
		const g = new Graph()
		load(g, generate("clusters", 2))
		g.note[0] = "# Notes\n\nwith *markdown*"
		const doc = toDoc(g, { x: 3, y: 4, z: 0.5 })
		const url = new URL(await shareLink(doc))
		expect(await readShareLink(url.hash)).toEqual(doc)
	})
	it("rejects garbage, invalid canvases and zip bombs", () => {
		expect(unpack(new Uint8Array([1, 2, 3]))).toBeNull()
		expect(unpack(deflateSync(new TextEncoder().encode('{"v":2}')))).toBeNull()
		const bomb = deflateSync(new Uint8Array(64 * 1024 * 1024))
		expect(bomb.length).toBeLessThan(100_000)
		expect(unpack(bomb)).toBeNull()
	})
	it("keeps a typical small canvas short enough to live in the URL", async () => {
		const g = new Graph()
		load(g, generate("tree", 1))
		for (let i = 0; i < 60; i++) g.title[i] = `Node ${i}`
		const { hash } = new URL(await shareLink(toDoc(g)))
		expect(hash).toMatch(/^#c=[\w-]{1,4000}$/)
	})
})
