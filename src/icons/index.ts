/**
 * Icon sources behind one interface. A node's icon is a reference "source:name", e.g. "emoji:🧠" or
 * "lucide:house". Sources load their data lazily, on first search or first draw.
 */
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

import { emoji } from "./emoji"
import { lucide } from "./lucide"

export const SOURCES: IconSource[] = [emoji, lucide]

const split = (ref: string): [IconSource | undefined, string] => {
	const k = ref.indexOf(":")
	const id = ref.slice(0, k)
	return [SOURCES.find((s) => s.id === id), ref.slice(k + 1)]
}

let onLoad = () => {}
/** Called when lazily loaded icon data arrives, so the canvas can redraw. */
export const whenIconsLoad = (f: () => void) => {
	onLoad = f
}

export function drawIcon(
	ctx: CanvasRenderingContext2D,
	ref: string,
	x: number,
	y: number,
	size: number,
	color: string,
) {
	const [src, name] = split(ref)
	if (src && !src.draw(ctx, name, x, y, size, color)) src.load().then(() => onLoad())
}
