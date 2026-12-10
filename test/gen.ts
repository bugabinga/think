import type { Doc, LinkRec, NodeRec } from "../src/core/doc"
import { Link } from "../src/core/graph"

/** Deterministic test graphs, placed randomly so the physics has to untangle them. */
export function rng(seed: number) {
	let s = seed >>> 0 || 1
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0
		return s / 4294967296
	}
}
const { Group: G, Depends: D, Loose: L, Opposes: O } = Link
type R = () => number
const int = (r: R, n: number) => Math.floor(r() * n)
const place = (n: number, r: R, size: number): NodeRec[] =>
	Array.from({ length: n }, (_, i) => [i, (r() - 0.5) * size, (r() - 0.5) * size, 0, 4])

const generators: Record<string, (r: R) => { nodes: NodeRec[]; links: LinkRec[] }> = {
	tree(r) {
		const links: LinkRec[] = []
		for (let i = 1; i < 60; i++) links.push([int(r, i), i, G])
		return { nodes: place(60, r, 700), links }
	},
	clusters(r) {
		const k = 6
		const m = 8
		const nodes: NodeRec[] = []
		const links: LinkRec[] = []
		for (let c = 0; c < k; c++)
			for (let j = 0; j < m; j++) {
				const i = c * m + j
				nodes.push([i, (r() - 0.5) * 900, (r() - 0.5) * 900, (c % 7) + 1, 4])
				if (j) links.push([c * m + int(r, j), i, G])
			}
		const pick = (n: number, t: Link, cross: boolean) => {
			for (let q = 0; q < n; q++) {
				const a = int(r, k * m)
				const b = int(r, k * m)
				if (cross ? Math.floor(a / m) !== Math.floor(b / m) : a !== b) links.push([a, b, t])
			}
		}
		pick(12, D, true)
		pick(6, L, false)
		pick(2, O, false)
		return { nodes, links }
	},
	smallworld(r) {
		const n = 70
		const links: LinkRec[] = []
		for (let i = 0; i < n; i++) {
			links.push([i, (i + 1) % n, r() < 0.6 ? G : D])
			if (r() < 0.5) links.push([i, (i + 2) % n, L])
		}
		for (let q = 0; q < 8; q++) links.push([int(r, n), int(r, n), D])
		return { nodes: place(n, r, 800), links }
	},
	dense(r) {
		const links: LinkRec[] = []
		for (let q = 0; q < 100; q++) links.push([int(r, 40), int(r, 40), [G, D, L][q % 3] as Link])
		return { nodes: place(40, r, 600), links }
	},
	grid(r) {
		const k = 9
		const links: LinkRec[] = []
		for (let y = 0; y < k; y++)
			for (let x = 0; x < k; x++) {
				const i = y * k + x
				if (x) links.push([i - 1, i, G])
				if (y) links.push([i - k, i, G])
			}
		return { nodes: place(k * k, r, 800), links }
	},
	big(r) {
		const k = 40
		const m = 15
		const nodes: NodeRec[] = []
		const links: LinkRec[] = []
		for (let c = 0; c < k; c++)
			for (let j = 0; j < m; j++) {
				const i = c * m + j
				nodes.push([i, (r() - 0.5) * 3500, (r() - 0.5) * 3500, (c % 7) + 1, 4])
				if (j) links.push([c * m + int(r, j), i, G])
			}
		for (let q = 0; q < 120; q++) {
			const a = int(r, k * m)
			const b = int(r, k * m)
			if (Math.floor(a / m) !== Math.floor(b / m)) links.push([a, b, q % 4 ? D : L])
		}
		return { nodes, links }
	},
}
export const GRAPHS = Object.keys(generators)

export function generate(name: string, seed: number): Doc {
	const { nodes, links } = generators[name](rng(seed * 7919 + name.length))
	const seen = new Set<string>()
	return {
		v: 1,
		nodes,
		links: links.filter(([a, b]) => {
			const k = a < b ? `${a}_${b}` : `${b}_${a}`
			if (a === b || seen.has(k)) return false
			seen.add(k)
			return true
		}),
	}
}
