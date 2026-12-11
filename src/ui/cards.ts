/** Keys that move through the page without closing a card. */
const PASSES = new Set(["Tab", "Shift", "Control", "Alt", "Meta"])

/**
 * Side cards over the canvas (the gestures help, physics tuning), one open at a time. A press on the
 * canvas, Escape or a key meant for the canvas closes an open card and does nothing else: nothing
 * happens unseen behind it. Keys that work the card (arrows, Enter, Space) stay with it.
 */
export class Cards {
	constructor(canvas: HTMLElement) {
		addEventListener("pointerdown", (e) => e.target === canvas && this.close(e), { capture: true })
		addEventListener("keydown", (e) => this.close(e), { capture: true })
	}

	/** Opens `card`, closing any other, or closes it if open; true if it is open now. */
	toggle(card: HTMLElement) {
		const opening = card.hidden
		this.close()
		card.hidden = !opening
		return opening
	}

	/** Consume an event only if it dismisses the visible card. */
	close(e?: Event) {
		const card = document.querySelector<HTMLElement>(".card:not([hidden])")
		if (!card || (e instanceof KeyboardEvent && !this.closes(e, card))) return
		const focus = document.activeElement
		if (focus instanceof HTMLElement && card.contains(focus)) focus.blur()
		card.hidden = true
		e?.stopPropagation()
	}

	/** Escape anywhere; in a card, a letter typed past it; elsewhere, any key not a field's or a button's. */
	private closes(e: KeyboardEvent, card: HTMLElement) {
		const t = e.target as Element
		if (e.key === "Escape") return true
		if (card.contains(t)) return e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey
		return (
			!PASSES.has(e.key) &&
			!t.closest?.("input,textarea") &&
			!((e.key === "Enter" || e.key === " ") && t.closest?.("button,a,[tabindex]"))
		)
	}
}
