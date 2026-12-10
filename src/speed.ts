/** Recent pointer positions on screen, oldest first; t in ms. */
export type Trail = { t: number; x: number; y: number }[]

/**
 * Pointer speed (px/s) over about the last `window` ms, from the newest sample at least that old to the
 * newest one. Trims older samples. The caller adds a sample every frame too, so after a rest the speed
 * falls to 0 and a flick that follows is measured from where it started, not from long ago.
 */
export function speed(trail: Trail, now: number, window = 60) {
	while (trail.length > 2 && now - trail[1].t >= window) trail.shift()
	if (trail.length < 2) return 0
	const a = trail[0]
	const b = trail[trail.length - 1]
	return (Math.hypot(b.x - a.x, b.y - a.y) * 1000) / Math.max(now - a.t, 16)
}
