/**
 * Work in flight outside the page's own clock: storage, the network, code and fonts loading. Counted, so
 * whoever moves time by hand (the end-to-end tests) can wait until all of it is done; then the page is in
 * one exact state, however fast the machine.
 */
let pending = 0
let waiting: (() => void)[] = []

/** `work`, counted while it runs. */
export function io<T>(work: Promise<T>): Promise<T> {
	pending++
	return work.finally(() => {
		if (--pending) return
		for (const w of waiting) w()
		waiting = []
	})
}

/** A task later, not a timer (timers may be held): by then, what finished work set off has run. */
const later = () =>
	new Promise<void>((done) => {
		const c = new MessageChannel()
		c.port1.onmessage = () => {
			c.port1.close()
			done()
		}
		c.port2.postMessage(null)
	})

/** Whether a font is loading: drawing text sets one off, before any event says so. */
const fontsLoading = () => document.fonts.status === "loading"

/** Resolves once no work is in flight, nor set off by work that just finished; fonts included. */
export async function quiet() {
	do {
		while (pending) await new Promise<void>((w) => waiting.push(w))
		if (fontsLoading()) await document.fonts.ready
		await later()
	} while (pending || fontsLoading())
}
