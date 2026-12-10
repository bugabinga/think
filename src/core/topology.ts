import { type Graph, Link } from "./graph"

export interface Group {
	nodes: number[]
	links: number[]
}

export interface Topology {
	/** Connected components over Group links. */
	groups: Group[]
	/** 1 for Depends links that lie on a dependency cycle. */
	cyclic: Uint8Array
}

/** Derives groups (union-find over Group links) and dependency cycles (iterative Tarjan SCC). */
export function topology(g: Graph): Topology {
	const n = g.nodeEnd
	const parent = new Int32Array(n)
	for (let i = 0; i < n; i++) parent[i] = i
	const find = (i: number) => {
		while (parent[i] !== i) i = parent[i] = parent[parent[i]]
		return i
	}
	const inGroup = new Uint8Array(n)
	// dependency adjacency in CSR form
	const outDeg = new Int32Array(n + 1)
	for (let e = 0; e < g.linkEnd; e++) {
		if (!g.linkAlive[e]) continue
		const a = g.a[e]
		const b = g.b[e]
		if (g.type[e] === Link.Group) {
			inGroup[a] = inGroup[b] = 1
			parent[find(a)] = find(b)
		} else if (g.type[e] === Link.Depends) outDeg[a + 1]++
	}
	for (let i = 0; i < n; i++) outDeg[i + 1] += outDeg[i]
	const adj = new Int32Array(outDeg[n])
	const fill = outDeg.slice(0, n)
	for (let e = 0; e < g.linkEnd; e++)
		if (g.linkAlive[e] && g.type[e] === Link.Depends) adj[fill[g.a[e]]++] = g.b[e]

	const byRoot = new Map<number, Group>()
	for (let i = 0; i < n; i++) {
		if (!inGroup[i] || !g.alive(i)) continue
		const r = find(i)
		let grp = byRoot.get(r)
		if (!grp) {
			grp = { nodes: [], links: [] }
			byRoot.set(r, grp)
		}
		grp.nodes.push(i)
	}
	for (let e = 0; e < g.linkEnd; e++)
		if (g.linkAlive[e] && g.type[e] === Link.Group) byRoot.get(find(g.a[e]))?.links.push(e)

	const comp = sccs(n, outDeg, adj)
	const size = new Int32Array(n)
	for (let i = 0; i < n; i++) if (comp[i] >= 0) size[comp[i]]++
	const cyclic = new Uint8Array(g.linkCapacity)
	for (let e = 0; e < g.linkEnd; e++) {
		if (!g.linkAlive[e] || g.type[e] !== Link.Depends) continue
		const c = comp[g.a[e]]
		if (c >= 0 && c === comp[g.b[e]] && size[c] > 1) cyclic[e] = 1
	}
	return { groups: [...byRoot.values()], cyclic }
}

/** Tarjan's strongly connected components without recursion. Returns the component id per node. */
function sccs(n: number, start: Int32Array, adj: Int32Array): Int32Array {
	const index = new Int32Array(n).fill(-1)
	const low = new Int32Array(n)
	const comp = new Int32Array(n).fill(-1)
	const onStack = new Uint8Array(n)
	const stack: number[] = []
	const call: number[] = [] // DFS frames: node, next edge offset
	let counter = 0
	let comps = 0
	for (let root = 0; root < n; root++) {
		if (index[root] >= 0 || start[root] === start[root + 1]) continue
		call.push(root, start[root])
		index[root] = low[root] = counter++
		stack.push(root)
		onStack[root] = 1
		while (call.length) {
			const v = call[call.length - 2]
			const k = call[call.length - 1]
			if (k < start[v + 1]) {
				call[call.length - 1]++
				const w = adj[k]
				if (index[w] < 0) {
					index[w] = low[w] = counter++
					stack.push(w)
					onStack[w] = 1
					call.push(w, start[w])
				} else if (onStack[w] && index[w] < low[v]) low[v] = index[w]
				continue
			}
			call.length -= 2
			if (call.length) {
				const p = call[call.length - 2]
				if (low[v] < low[p]) low[p] = low[v]
			}
			if (low[v] === index[v]) {
				let w: number
				do {
					w = stack.pop() as number
					onStack[w] = 0
					comp[w] = comps
				} while (w !== v)
				comps++
			}
		}
	}
	return comp
}
