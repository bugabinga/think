import type { IconEntry, IconSource } from "./index"

const FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'
let data: [string, string][] | undefined
let loading: Promise<void> | undefined

/** System colour emoji; drawn as text, searched by emojilib's keywords. */
export const emoji: IconSource = {
	id: "emoji",
	label: "Emoji",
	load() {
		loading ??= import("emojilib").then((m) => {
			const lib = m.default as Record<string, string[]>
			data = Object.entries(lib).map(([e, words]) => [e, words.join(" ").replaceAll("_", " ")])
		})
		return loading
	},
	search(query, limit) {
		const q = query.trim().toLowerCase()
		const out: IconEntry[] = []
		for (const [e, words] of data ?? []) {
			if (q && !words.includes(q)) continue
			out.push({ ref: `emoji:${e}`, label: words.split(" ", 4).join(" ") })
			if (out.length >= limit) break
		}
		return out
	},
	draw(ctx, name, x, y, size) {
		ctx.font = `${size}px ${FONT}`
		ctx.textAlign = "center"
		ctx.textBaseline = "middle"
		ctx.fillText(name, x, y + size * 0.06)
		return true
	},
}
