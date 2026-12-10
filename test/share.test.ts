import { deflateSync } from "fflate"
import { describe, expect, it } from "vitest"
import { load, toDoc } from "../src/core/doc"
import { Graph } from "../src/core/graph"
import { pack, unpack } from "../src/share"
import { generate } from "./gen"

describe("share packing", () => {
	it("round-trips a canvas", () => {
		const g = new Graph()
		load(g, generate("clusters", 2))
		g.note[0] = "# Notes\n\nwith *markdown*"
		const doc = toDoc(g, { x: 3, y: 4, z: 0.5 })
		expect(unpack(pack(doc))).toEqual(doc)
	})
	it("rejects garbage, invalid canvases and zip bombs", () => {
		expect(unpack(new Uint8Array([1, 2, 3]))).toBeNull()
		expect(unpack(deflateSync(new TextEncoder().encode('{"v":2}')))).toBeNull()
		const bomb = deflateSync(new Uint8Array(64 * 1024 * 1024))
		expect(bomb.length).toBeLessThan(100_000)
		expect(unpack(bomb)).toBeNull()
	})
	it("keeps a typical small canvas short enough to live in the URL", () => {
		const g = new Graph()
		load(g, generate("tree", 1))
		for (let i = 0; i < 60; i++) g.title[i] = `Node ${i}`
		expect(pack(toDoc(g)).length * (4 / 3)).toBeLessThan(4000)
	})
})
