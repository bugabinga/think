/** What every icon source is, and the ranking they share for search. */

export interface IconEntry {
	ref: string
	label: string
}

export interface IconSource {
	id: string
	label: string
	/** Resolves once the source can search and draw. */
	load(): Promise<void>
	search(query: string, limit: number): IconEntry[]
	/** Draws the icon centred at (x, y), `size` px tall. Returns false while its data is still loading. */
	draw(
		ctx: CanvasRenderingContext2D,
		name: string,
		x: number,
		y: number,
		size: number,
		color: string,
	): boolean
}

/**
 * Items matching a query, best first: the text equals it, then starts with it, then has a word starting
 * with it, then contains it. An empty query lists items in their own order.
 */
export function rank<T>(items: T[], q: string, text: (t: T) => string, limit: number): T[] {
	if (!q) return items.slice(0, limit)
	const tiers: T[][] = [[], [], [], []]
	for (const it of items) {
		const s = text(it)
		const k = s.indexOf(q)
		if (k < 0) continue
		const tier = s === q ? 0 : k === 0 ? 1 : /[\s-]/.test(s[k - 1]) ? 2 : 3
		tiers[tier].push(it)
	}
	return tiers.flat().slice(0, limit)
}
