import { type Config, config, typeParams } from "./config"
import { F, type Graph, Link } from "./graph"
import { type Topology, topology } from "./topology"

export const STEP = 1 / 120
/** Spatial hash: cell size (px); buckets grow with the canvas, two per item, so chains stay short. */
const CELL = 160
const buckets = (n: number) => 2 ** Math.max(12, Math.ceil(Math.log2(2 * n)))
const hash = (x: number, y: number, mask: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) & mask
const cell = (v: number) => Math.floor(v / CELL)

/** A spatial hash of ids by CELL px cell; each id keeps its cell, which tells hash collisions apart. */
class Grid {
	head = new Int32Array(buckets(0)).fill(-1) // empty: nothing near
	next = new Int32Array(0)
	cx = new Int32Array(0)
	cy = new Int32Array(0)
	clear() {
		this.head.fill(-1)
	}
	/** Room for ids below `n`, empty. */
	size(n: number) {
		if (this.next.length >= n) return
		this.next = new Int32Array(n)
		this.cx = new Int32Array(n)
		this.cy = new Int32Array(n)
		this.head = new Int32Array(buckets(n)).fill(-1)
	}
	add(i: number, x: number, y: number) {
		this.cx[i] = cell(x)
		this.cy[i] = cell(y)
		const h = hash(this.cx[i], this.cy[i], this.head.length - 1)
		this.next[i] = this.head[h]
		this.head[h] = i
	}
	/** The first id in cell (gx, gy)'s bucket: follow `next`, skipping the ids not `in` that cell. */
	first(gx: number, gy: number) {
		return this.head[hash(gx, gy, this.head.length - 1)]
	}
	in(j: number, gx: number, gy: number) {
		return this.cx[j] === gx && this.cy[j] === gy
	}
}
/**
 * Most neighbours a node (or link) feels per step. A real layout has far fewer within range; a crafted
 * one with thousands stacked on one spot would otherwise cost the square of its size every step.
 */
const CROWD = 256
/** Velocity clamp, px/s. */
const MAX_V = 4000
/** Strain above 1 must last this long (s) before a link tears. */
const TEAR_HOLD = 0.02
/** Seconds a dropped node stays planted. */
const PLANTED = 1
/** A link must be stretched this much beyond its resting length (relative) for a yank to tear it. */
const TAUT = 0.15
/** Free (unlinked) nodes repel linked ones only within this range, so clusters don't drift away from them. */
const NEAR = 170
const LINK_GAP = 22
/**
 * Contact: nodes keep MARGIN px apart, pushed by NEAR_K per px within it and OVERLAP_K more per px of
 * overlap (hard: overlapping is never a rest); NUDGE_K scales the sideways nudge off an exact axis.
 */
const MARGIN = 18
const NEAR_K = 70
// Expanded outlines need more resistance against tight group springs before they overlap.
const GROWN_NEAR_K = 160
const OVERLAP_K = 400
const NUDGE_K = 40
/** Cooling: after COOL_DELAY s without interaction, damping rises by up to COOL_DAMPING over COOL_TIME s. */
const COOL_DELAY = 1.5
const COOL_TIME = 6
const COOL_DAMPING = 12
/** At rest: no node got SETTLE_DRIFT px (Manhattan) further in SETTLE_TIME s. */
const SETTLE_TIME = 0.5
const SETTLE_DRIFT = 8
/** After this long without interaction the layout counts as settled, even if crowded nodes still creep. */
const EXHAUST = 20
/**
 * Interaction warms only what it touches: the nodes within HOPS links of it, and within HEAT px. The rest
 * stays as it settled, frozen once EXHAUST s cold, so a nudge has a local effect on a big canvas.
 */
const HOPS = 2
const HEAT = 240
/**
 * How far out a node's `deg` neighbours must sit to fit around it side by side, were they all of size
 * `r`. Each link uses its own neighbour's size: a wide neighbour sits further out than a round one, so a
 * hub's neighbours lie on rings by size, not on one. Counts every link, whatever its type.
 */
const ring = (deg: number, r: number) => (deg > 2 ? (deg * (r + 10)) / Math.PI : 0)

/** A link this stretched (relative) between a warm and a frozen node thaws the frozen one: a drag pulls. */
const THAW = 0.6

/**
 * Force simulation over a Graph. Unlinked nodes never move on their own; pinned (dragged) nodes are moved
 * by the pointer only. Links leaving the pinned set tear when yanked: pulled taut while the pointer moves
 * at tearing speed.
 */
export class Simulation {
	cfg: Config
	/** Pointer speed relative to tearing speed, set by whoever drags. */
	yank = 0
	/** Nodes just dropped, held still for a moment (see plant). */
	private planted: number[] = []
	private plantLeft = 0
	/** Per link: how close it is to tearing (1 = tears), for links leaving the dragged set. */
	strain = new Float32Array(0)
	topo: Topology = { groups: [], cyclic: new Uint8Array(0) }
	onTear: (e: number) => void = () => {}

	private topoVersion = -1
	private hold = new Float32Array(0)
	private base = new Float32Array(0)
	/** Nodes, and their radii, as last binned. */
	private grid = new Grid()
	private rad = new Float64Array(0)
	/** Per node: seconds since interaction last warmed it. */
	private cold = new Float32Array(0)
	/** The grid holds no or old positions (a new document): stir rebuilds it before looking near. */
	private gridStale = true
	/** Link midpoints. */
	private links = new Grid()
	private mid = new Float64Array(0)
	/** Warm incident links in slot order, for a local step on a mostly frozen canvas. */
	private active = new Int32Array(0)
	/** Include links reached by thawing during the spring pass, even midway through a word. */
	private includeLinks(i: number) {
		for (const e of this.g.linksOf(i)) this.active[e >>> 5] |= 1 << (e & 31)
	}

	private nextLink(e: number, local: boolean) {
		if (!local) return e
		let w = e >>> 5
		let bits = this.active[w] & (-1 << (e & 31))
		while (!bits && ++w < this.active.length) bits = this.active[w]
		return bits ? 32 * w + 31 - Math.clz32(bits & -bits) : this.g.linkEnd
	}

	private localLinks() {
		const g = this.g
		if (g.linkEnd < 512) return false
		let degree = 0
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!g.degree[i] || this.cold[i] > EXHAUST) continue
			degree += g.degree[i]
			if (degree > g.linkEnd / 8) return false // a dense step is cheaper in slot order directly
		}
		if (this.active.length < Math.ceil(g.linkEnd / 32))
			this.active = new Int32Array(Math.ceil(g.linkCapacity / 32))
		this.active.fill(0)
		for (let i = 0; i < g.nodeEnd; i++) if (g.degree[i] && this.cold[i] <= EXHAUST) this.includeLinks(i)
		return true
	}

	private stepCount = 0
	/** Includes steps taken out of sight under reduced motion. */
	get layoutVersion() {
		return this.stepCount
	}
	/** Seconds since the last interaction. */
	private idle = 0
	/** Places at the last settle sample, and when it was taken (idle time; -1: none since the last stir). */
	private was = new Float64Array(0)
	private sampledAt = -1
	/** Some node was warm at the last step: with none, a step has nothing to move and costs nothing. */
	private anyWarm = true
	private seed = 1

	constructor(
		readonly g: Graph,
		cfg: Config = config(),
	) {
		this.cfg = cfg
	}

	private size() {
		const g = this.g
		if (this.strain.length < g.linkCapacity) {
			const n = g.linkCapacity
			const keep = (a: Float32Array) => {
				const b = new Float32Array(n)
				b.set(a)
				return b
			}
			this.strain = keep(this.strain)
			this.hold = keep(this.hold)
			const had = this.base.length
			this.base = keep(this.base)
			this.base.fill(-1, had) // not measured yet
			this.links.size(n)
			this.mid = new Float64Array(n * 2)
		}
		if (this.rad.length < g.nodeCapacity) {
			this.gridStale = true
			const cold = new Float32Array(g.nodeCapacity) // new nodes are warm
			cold.set(this.cold)
			this.cold = cold
			this.rad = new Float64Array(g.nodeCapacity)
			this.grid.size(g.nodeCapacity) // no grid yet: nothing near
		}
	}

	/** Interaction needs the buffers immediately; only drawing and stepping need derived topology. */
	sync(): Topology {
		this.size()
		const g = this.g
		if (this.topoVersion !== g.topology) {
			this.topoVersion = g.topology
			this.topo = topology(g)
		}
		return this.topo
	}

	/** Settled for good: long enough without interaction that any remaining motion is a slow creep. */
	get exhausted() {
		return this.idle > EXHAUST
	}

	/**
	 * Called after each frame's steps: true once the layout came to rest, so it can sleep. At rest means
	 * no node got SETTLE_DRIFT px further in the last SETTLE_TIME s since the last stir (speed alone misses
	 * a layout that jitters in place: fast, but going nowhere), or exhausted.
	 */
	settled(): boolean {
		if (this.exhausted) return true
		if (this.sampledAt >= 0 && this.idle - this.sampledAt < SETTLE_TIME) return false
		const { x, y, nodeEnd } = this.g
		if (this.was.length < nodeEnd * 2) this.was = new Float64Array(nodeEnd * 4)
		let far = this.sampledAt < 0 ? Number.POSITIVE_INFINITY : 0 // the first look only takes the places
		for (let i = 0, w = this.was; i < nodeEnd; i++) {
			const d = Math.abs(x[i] - w[2 * i]) + Math.abs(y[i] - w[2 * i + 1])
			if (d > far) far = d
			w[2 * i] = x[i]
			w[2 * i + 1] = y[i]
		}
		this.sampledAt = this.idle
		return far < SETTLE_DRIFT
	}

	/** Settled, or loaded as it was left: nothing moves until interaction warms it. */
	freeze() {
		this.sync()
		this.cold.fill(EXHAUST + 1)
		this.base.fill(-1) // link ids may have changed: each link's resting stretch is measured afresh
		this.gridStale = true
		this.anyWarm = false
	}

	/** The nodes still moving freely, to warm again with `thaw` when an undo goes back to them. */
	warmIds(): number[] {
		this.sync()
		const ids = []
		for (let i = 0; i < this.g.nodeEnd; i++) if (this.cold[i] <= EXHAUST && this.g.alive(i)) ids.push(i)
		return ids
	}

	/** Warms exactly `nodes`, none around them. */
	thaw(nodes: number[]) {
		if (!nodes.length) return
		this.sync()
		this.idle = 0
		this.sampledAt = -1
		this.anyWarm = true
		for (const i of nodes) if (i < this.g.nodeEnd) this.cold[i] = 0
	}

	/**
	 * Marks user interaction: undoes cooling, so the layout reacts at full strength. Only around `nodes`,
	 * if given (see HOPS, HEAT; without what is merely `near` them: those it moves only once it bumps into
	 * them); all of it otherwise.
	 */
	stir(nodes?: Iterable<number>, near = true) {
		this.idle = 0
		this.sampledAt = -1 // settled() measures from here: what moved before does not count
		this.anyWarm = true
		const g = this.g
		this.size()
		const cold = this.cold
		const seeds = nodes ? [...nodes].filter((i) => i < g.nodeEnd) : []
		if (!nodes || seeds.length > g.nodeEnd / 2) return cold.fill(0) // most of it: all of it, at once
		if (!seeds.length) return
		if (this.gridStale) this.buildGrid()
		let front = seeds
		const reached = new Set(seeds)
		for (let h = 0; h < HOPS && front.length; h++) {
			const next: number[] = []
			for (const i of front)
				for (const j of g.neighbours(i)) {
					if (reached.has(j)) continue
					reached.add(j)
					next.push(j)
				}
			front = next
		}
		for (const i of reached) cold[i] = 0
		// and what lies near, linked or not: through the grid, as last binned
		const { grid } = this
		const span = Math.ceil(HEAT / CELL)
		const H2 = HEAT * HEAT
		if (near)
			for (const i of seeds) {
				const cx = cell(g.x[i])
				const cy = cell(g.y[i])
				for (let gx = cx - span; gx <= cx + span; gx++)
					for (let gy = cy - span; gy <= cy + span; gy++)
						for (let j = grid.first(gx, gy); j !== -1; j = grid.next[j])
							if (j < g.nodeEnd && grid.in(j, gx, gy)) {
								const dx = g.x[j] - g.x[i]
								const dy = g.y[j] - g.y[i]
								if (dx * dx + dy * dy < H2) cold[j] = 0
							}
			}
	}

	/**
	 * Plants `nodes` where they are for `seconds` (or until the layout sleeps), while what they pulled along
	 * catches up: a drop lands where it is dropped, a link's target holds.
	 */
	plant(nodes: Iterable<number>, seconds = PLANTED) {
		this.unplant()
		this.planted = [...nodes]
		for (const i of this.planted) this.g.flags[i] |= F.Held
		this.plantLeft = seconds
	}

	/** Lets planted nodes move again: their time is up, or the simulation went to sleep. */
	unplant() {
		for (const i of this.planted) this.g.flags[i] &= ~F.Held
		this.planted = []
		this.plantLeft = 0
	}

	private random() {
		this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
		return this.seed / 4294967296 - 0.5
	}

	/** Advances by dt seconds; returns the fastest node speed (px/s), a measure for tests and tuning. */
	step(dt: number): number {
		if (this.plantLeft > 0) {
			this.plantLeft -= dt
			if (this.plantLeft <= 0) this.unplant()
		}
		if (!this.anyWarm) {
			this.idle += dt
			return 0
		}
		const g = this.g
		const c = this.cfg
		const { x, y, vx, vy, flags, degree } = g
		const { groups } = this.sync()
		// untangling forces are smooth and costly: run them every other step with twice the dt
		const slow = (++this.stepCount & 1) === 0
		const sdt = dt * 2
		this.buildGrid()

		// springs, and tearing of links pulled out of the dragged set
		const params = [Link.Group, Link.Depends, Link.Loose, Link.Opposes].map((t) => typeParams(c, t))
		const cold = this.cold
		const local = this.localLinks()
		if (local) this.strain.fill(0)
		for (let e = this.nextLink(0, local); e < g.linkEnd; e = this.nextLink(e + 1, local)) {
			if (!g.linkAlive[e]) continue
			const fa = cold[g.a[e]] > EXHAUST
			const fb = cold[g.b[e]] > EXHAUST
			if (fa && fb) {
				this.strain[e] = 0 // frozen at both ends: no force can move it
				continue
			}
			const t = g.type[e] as Link
			const [lenF, kF] = params[t]
			const a = g.a[e]
			const b = g.b[e]
			const dx = x[b] - x[a]
			const dy = y[b] - y[a]
			const d = Math.hypot(dx, dy) || 0.01
			const ra = this.rad[a]
			const rb = this.rad[b]
			// Leave the contact margin between the actual outlines, with no second padding allowance.
			// Wide neighbours still need their own ring spacing; between hubs, leave room for both rings.
			const rest = Math.max(
				(c.rest + ra + rb) * lenF,
				ra + rb + MARGIN,
				ring(degree[a], rb) + ring(degree[b], ra),
			)
			const s = (d - rest) / rest
			if (this.base[e] < 0) this.base[e] = Math.max(s, 0) // as found: its rest, not a pull
			if (fa !== fb && s - this.base[e] > THAW) {
				// pulled far: what it pulls on comes along, and so on down the line
				if (fa) cold[a] = cold[b]
				else cold[b] = cold[a]
				if (local) this.includeLinks(fa ? a : b)
			}
			const pa = flags[a] & F.Pinned
			const pb = flags[b] & F.Pinned
			// resting pre-stretch (from repulsion) doesn't count toward tearing
			// (as it was when last warm at both ends: what thawing measures against too)
			if (pa === pb && !fa && !fb) this.base[e] = Math.max(s, 0)
			this.strain[e] = pa !== pb && t !== Link.Opposes && s - this.base[e] > TAUT ? this.yank : 0
			let force = c.spring * kF * (d - rest)
			if (t === Link.Opposes && force > 0) force = 0 // opposes only pushes
			const f = (force / d) * dt
			if (!pa) {
				vx[a] += dx * f
				vy[a] += dy * f
			}
			if (!pb) {
				vx[b] -= dx * f
				vy[b] -= dy * f
			}
			if (this.strain[e] > 1) {
				this.hold[e] += dt
				if (this.hold[e] > TEAR_HOLD) {
					this.hold[e] = 0
					this.onTear(e)
					g.removeLink(e)
					// Later springs and contacts in this step need the new outlines.
					this.rad[a] = g.radius(a)
					this.rad[b] = g.radius(b)
				}
			} else this.hold[e] = pa !== pb ? Math.max(0, this.hold[e] - dt * 2) : 0
		}

		if (slow && c.freeLink > 0) this.pushLinksOffFreeNodes(c.freeLink * sdt, local)
		if (slow && c.linkLink > 0) this.spreadLinks(c.linkLink * sdt * 0.5, c.linkRange, local)

		if (c.cohesion > 0) {
			const k = c.cohesion * dt
			for (const grp of groups) {
				if (grp.nodes.length < 3) continue
				let cx = 0
				let cy = 0
				for (const i of grp.nodes) {
					cx += x[i]
					cy += y[i]
				}
				cx /= grp.nodes.length
				cy /= grp.nodes.length
				for (const i of grp.nodes)
					if (!(flags[i] & F.Pinned)) {
						vx[i] += (cx - x[i]) * k
						vy[i] += (cy - y[i]) * k
					}
			}
		}

		// node-node repulsion (soft, long range) and collision (hard, short range)
		const R = c.range
		const R2 = R * R
		const near = Math.min(R, NEAR)
		const span = Math.ceil(R / CELL)
		const { grid, rad } = this
		const { next } = grid
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!(flags[i] & F.Alive) || flags[i] & F.Pinned || degree[i] === 0 || cold[i] > EXHAUST) continue
			const xi = x[i]
			const yi = y[i]
			const cx = cell(xi)
			const cy = cell(yi)
			const ri = rad[i]
			let ax = 0
			let ay = 0
			let felt = 0
			scan: for (let gx = cx - span; gx <= cx + span; gx++)
				for (let gy = cy - span; gy <= cy + span; gy++)
					for (let j = grid.first(gx, gy); j !== -1; j = next[j]) {
						// a dragged unlinked node exerts no force, so it can approach anything freely
						if (j === i || (flags[j] & F.Pinned && degree[j] === 0) || !grid.in(j, gx, gy)) continue
						let dx = xi - x[j]
						let dy = yi - y[j]
						let d2 = dx * dx + dy * dy
						if (d2 > R2) continue
						if (++felt > CROWD) break scan
						if (d2 < 1e-4) {
							dx = this.random()
							dy = this.random()
							d2 = dx * dx + dy * dy
						}
						const d = Math.sqrt(d2)
						let f = 0
						if (!(flags[j] & F.Pinned)) {
							const free = degree[j] === 0
							const r = free ? near : R
							if (d < r) {
								const q = 1 - d / r
								f += (free ? c.repel * 0.4 : c.repel) * q * q
							}
						}
						const touch = ri + rad[j] + MARGIN
						if (d < ri + rad[j] && cold[j] > cold[i]) cold[j] = cold[i] // a frozen node bumped into thaws
						if (d < touch) {
							const nearK = degree[i] > 1 || degree[j] > 1 ? GROWN_NEAR_K : NEAR_K
							f += nearK * (touch - d) + (d < ri + rad[j] ? OVERLAP_K * (ri + rad[j] - d) : 0)
							// crowded on one exact axis, every force acts along it: a sideways nudge breaks the
							// symmetry, and stops as soon as the pair leaves the axis
							if (Math.abs(dx) < 0.01 * d || Math.abs(dy) < 0.01 * d) {
								ax += this.random() * NUDGE_K * (touch - d)
								ay += this.random() * NUDGE_K * (touch - d)
							}
						}
						ax += (dx / d) * f
						ay += (dy / d) * f
					}
			vx[i] += ax * dt
			vy[i] += ay * dt
		}

		this.idle += dt
		let maxV = 0
		let warmNodes = 0
		let coldAt = -1
		let damp = 1
		for (let i = 0; i < g.nodeEnd; i++) {
			if (!(flags[i] & F.Alive) || degree[i] === 0) continue
			cold[i] += dt
			const t = cold[i]
			if (t <= EXHAUST) warmNodes++
			if (flags[i] & (F.Pinned | F.Held) || t > EXHAUST) {
				vx[i] = vy[i] = 0 // held in place, or frozen: no speed builds up to carry it off later
				continue
			}
			if (t !== coldAt) {
				// cooling: damping rises with time since the node was last warmed (most share one time)
				coldAt = t
				const k = Math.min(1, Math.max(0, (t - COOL_DELAY) / COOL_TIME))
				damp = Math.exp(-(c.damping + COOL_DAMPING * k * k) * dt)
			}
			let ux = vx[i] * damp
			let uy = vy[i] * damp
			let v = Math.hypot(ux, uy)
			if (v > MAX_V) {
				ux *= MAX_V / v
				uy *= MAX_V / v
				v = MAX_V
			}
			vx[i] = ux
			vy[i] = uy
			x[i] += ux * dt
			y[i] += uy * dt
			if (v > maxV) maxV = v
		}
		this.anyWarm = warmNodes > 0
		return maxV
	}

	private buildGrid() {
		const g = this.g
		this.gridStale = false
		this.grid.clear()
		for (let i = 0; i < g.nodeEnd; i++)
			if (g.alive(i)) {
				this.rad[i] = g.radius(i)
				this.grid.add(i, g.x[i], g.y[i])
			}
	}

	/** A link lying over an unlinked node bends away from it; the node stays put. */
	private pushLinksOffFreeNodes(k: number, local: boolean) {
		const g = this.g
		const { x, y, vx, vy, flags, degree } = g
		const { grid, rad, cold } = this
		for (let e = this.nextLink(0, local); e < g.linkEnd; e = this.nextLink(e + 1, local)) {
			if (!g.linkAlive[e]) continue
			const a = g.a[e]
			const b = g.b[e]
			if (cold[a] > EXHAUST && cold[b] > EXHAUST) continue // frozen: the push would move nothing
			const ax = x[a]
			const ay = y[a]
			const lx = x[b] - ax
			const ly = y[b] - ay
			const l2 = lx * lx + ly * ly
			if (l2 < 1) continue
			const reach = 26 + LINK_GAP
			const x0 = cell(Math.min(ax, x[b]) - reach)
			const x1 = cell(Math.max(ax, x[b]) + reach)
			const y0 = cell(Math.min(ay, y[b]) - reach)
			const y1 = cell(Math.max(ay, y[b]) + reach)
			if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) continue // very long link: skip
			let seen = 0
			scan: for (let gx = x0; gx <= x1; gx++)
				for (let gy = y0; gy <= y1; gy++)
					for (let j = grid.first(gx, gy); j !== -1; j = grid.next[j]) {
						if (++seen > CROWD * 4) break scan
						if (degree[j] !== 0 || flags[j] & F.Pinned || j === a || j === b || !grid.in(j, gx, gy)) continue
						const t = ((x[j] - ax) * lx + (y[j] - ay) * ly) / l2
						if (t < 0.04 || t > 0.96) continue
						const qx = x[j] - (ax + t * lx)
						const qy = y[j] - (ay + t * ly)
						const d = Math.hypot(qx, qy)
						const reachJ = rad[j] + LINK_GAP
						if (d >= reachJ) continue
						const f = (k * (reachJ - d)) / reachJ
						const l = Math.sqrt(l2)
						// exactly on the line: push along the normal
						const ux = d > 0.5 ? qx / d : -ly / l
						const uy = d > 0.5 ? qy / d : lx / l
						if (!(flags[a] & F.Pinned)) {
							vx[a] -= ux * f * (1 - t)
							vy[a] -= uy * f * (1 - t)
						}
						if (!(flags[b] & F.Pinned)) {
							vx[b] -= ux * f * t
							vy[b] -= uy * f * t
						}
					}
		}
	}

	/** Link midpoints repel each other: parallel links spread and angles fan out. */
	private spreadLinks(k: number, range: number, local: boolean) {
		const g = this.g
		const { x, y, vx, vy, flags } = g
		const { links, mid, cold } = this
		const frozen = (e: number) => cold[g.a[e]] > EXHAUST && cold[g.b[e]] > EXHAUST
		let left = Infinity,
			right = -Infinity,
			top = Infinity,
			bottom = -Infinity
		if (local) {
			// Frozen links still repel warm ones, but only within range of a warm midpoint.
			for (let e = this.nextLink(0, true); e < g.linkEnd; e = this.nextLink(e + 1, true)) {
				if (!g.linkAlive[e]) continue
				const mx = (x[g.a[e]] + x[g.b[e]]) * 0.5
				const my = (y[g.a[e]] + y[g.b[e]]) * 0.5
				left = Math.min(left, mx - range)
				right = Math.max(right, mx + range)
				top = Math.min(top, my - range)
				bottom = Math.max(bottom, my + range)
			}
			if (right < left) return
		}
		links.clear()
		for (let e = 0; e < g.linkEnd; e++)
			if (g.linkAlive[e]) {
				const mx = (x[g.a[e]] + x[g.b[e]]) * 0.5
				if (local && (mx < left || mx > right)) continue
				const my = (y[g.a[e]] + y[g.b[e]]) * 0.5
				if (local && (my < top || my > bottom)) continue
				mid[e * 2] = mx
				mid[e * 2 + 1] = my
				links.add(e, mid[e * 2], mid[e * 2 + 1])
			}
		const R2 = range * range
		const span = Math.ceil(range / CELL)
		for (let e = this.nextLink(0, local); e < g.linkEnd; e = this.nextLink(e + 1, local)) {
			if (!g.linkAlive[e] || frozen(e)) continue // a frozen pair moves nothing; a mixed one is met from its warm side
			const mx = mid[e * 2]
			const my = mid[e * 2 + 1]
			const cx = links.cx[e]
			const cy = links.cy[e]
			const a = g.a[e]
			const b = g.b[e]
			const fa = !(flags[a] & F.Pinned)
			const fb = !(flags[b] & F.Pinned)
			let felt = 0
			scan: for (let gx = cx - span; gx <= cx + span; gx++)
				for (let gy = cy - span; gy <= cy + span; gy++)
					for (let o = links.first(gx, gy); o !== -1; o = links.next[o]) {
						// each pair once: from the lower warm link, or from the warm one if the other is frozen
						if (o === e || (o < e && !frozen(o)) || !links.in(o, gx, gy)) continue
						let dx = mx - mid[o * 2]
						let dy = my - mid[o * 2 + 1]
						let d2 = dx * dx + dy * dy
						if (d2 > R2) continue
						if (++felt > CROWD) break scan
						if (d2 < 1e-4) {
							dx = this.random()
							dy = this.random()
							d2 = dx * dx + dy * dy
						}
						const d = Math.sqrt(d2)
						const q = 1 - d / range
						const f = (k * q * q) / d
						const fx = dx * f
						const fy = dy * f
						const oa = g.a[o]
						const ob = g.b[o]
						if (fa) {
							vx[a] += fx
							vy[a] += fy
						}
						if (fb) {
							vx[b] += fx
							vy[b] += fy
						}
						if (!(flags[oa] & F.Pinned)) {
							vx[oa] -= fx
							vy[oa] -= fy
						}
						if (!(flags[ob] & F.Pinned)) {
							vx[ob] -= fx
							vy[ob] -= fy
						}
					}
		}
	}
}
