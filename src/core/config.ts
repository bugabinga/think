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
	/** Stretch beyond rest (relative) at which a link pulled out of a drag tears. */
	tear: 1.25,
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
	groupTear: 1.8,
	dependsLen: 1,
	dependsK: 1,
	dependsTear: 1,
	looseLen: 1.7,
	looseK: 0.3,
	looseTear: 0.6,
	opposesLen: 1.9,
	opposesK: 1.2,
}

export type Config = { -readonly [K in keyof typeof DEFAULTS]: number }

export const config = (over: Partial<Config> = {}): Config => ({ ...DEFAULTS, ...over })

/** Length factor, stiffness factor and tear factor of a link type. */
export function typeParams(c: Config, t: Link): [number, number, number] {
	switch (t) {
		case Link.Group:
			return [c.groupLen, c.groupK, c.groupTear]
		case Link.Depends:
			return [c.dependsLen, c.dependsK, c.dependsTear]
		case Link.Loose:
			return [c.looseLen, c.looseK, c.looseTear]
		default:
			return [c.opposesLen, c.opposesK, Number.POSITIVE_INFINITY]
	}
}
