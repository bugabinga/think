import { Link } from "./graph"

/**
 * Physics tunables. Defaults were found by a parameter search over generated graphs
 * (trees, grids, clustered, small-world, dense, 600-node), scoring crossings, nodes on links,
 * overlaps and settle time; then checked by hand for feel.
 */
export const DEFAULTS = {
	/** Base spring stiffness. */
	spring: 38,
	damping: 3,
	/** Node-node repulsion strength and range (px). */
	repel: 4500,
	range: 420,
	/** Link length on top of both radii. */
	rest: 70,
	/** Pointer speed (screen px/s) at which a drag tears the links it stretches. */
	tearSpeed: 3000,
	/** How close (screen px) a dragged node must come to link. */
	snap: 48,
	/** Push of links off unlinked nodes lying on them. */
	freeLink: 2600,
	/** Link-link midpoint repulsion: fans links apart. */
	linkLink: 150,
	linkRange: 110,
	/** Group members drift toward their group's centre. */
	cohesion: 3,
	cloud: 0.45,
	groupLen: 0.6,
	groupK: 3,
	dependsLen: 1,
	dependsK: 1,
	looseLen: 1.7,
	looseK: 0.3,
	opposesLen: 1.9,
	opposesK: 1.2,
}

export type Config = { -readonly [K in keyof typeof DEFAULTS]: number }

export const config = (over: Partial<Config> = {}): Config => ({ ...DEFAULTS, ...over })

/** Length factor and stiffness factor of a link type. */
export function typeParams(c: Config, t: Link): [number, number] {
	switch (t) {
		case Link.Group:
			return [c.groupLen, c.groupK]
		case Link.Depends:
			return [c.dependsLen, c.dependsK]
		case Link.Loose:
			return [c.looseLen, c.looseK]
		default:
			return [c.opposesLen, c.opposesK]
	}
}
