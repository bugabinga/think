/** Keys that move through the page without closing a card. */
const PASSES = new Set(["Tab", "Shift", "Control", "Alt", "Meta"])

/**
 * Side cards over the canvas (the gestures help, physics tuning), one open at a time. A press on the
 * canvas, Escape or a key meant for the canvas closes an open card and does nothing else: nothing
 * happens unseen behind it. Keys that work the card (arrows, Enter, Space) stay with it.
 */
export class Cards {
	private list: HTMLElement[] = []

	constructor(canvas: HTMLElement) {
		addEventListener("pointerdown", (e) => e.target === canvas && this.close(e), { capture: true })
		addEventListener("keydown", (e) => this.closes(e) && this.close(e), { capture: true })
	}

	add(card: HTMLElement) {
		this.list.push(card)
	}

	/** Opens `card`, closing any other, or closes it if open; true if it is open now. */
	toggle(card: HTMLElement) {
		this.leave()
		for (const c of this.list) c.hidden = c === card ? !c.hidden : true
		return !card.hidden
	}

	/** Closes every card; an event that did so goes no further. */
	close(e?: Event) {
		if (this.list.every((c) => c.hidden)) return
		this.leave()
		for (const c of this.list) c.hidden = true
		e?.stopPropagation()
	}

	/** Escape anywhere; in a card, a letter typed past it; elsewhere, any key not a field's or a button's. */
	private closes(e: KeyboardEvent) {
		const t = e.target as Element
		if (e.key === "Escape") return true
		if (this.list.some((c) => c.contains(t)))
			return e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey
		return (
			!PASSES.has(e.key) &&
			!t.closest?.("input,textarea") &&
			!((e.key === "Enter" || e.key === " ") && t.closest?.("button,a,[tabindex]"))
		)
	}

	/** Focus in a card leaves it at once: the next key is the canvas's, not a hidden card's. */
	private leave() {
		const f = document.activeElement
		if (f instanceof HTMLElement && this.list.some((c) => c.contains(f))) f.blur()
	}
}
