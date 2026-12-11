import { io } from "../io"
import { type IconSource, rank } from "./source"

const FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'
let data: [string, string][] | undefined
let loading: Promise<void> | undefined

/** System colour emoji; drawn as text, searched by emojilib's keywords. */
export const emoji: IconSource = {
	id: "emoji",
	label: "Emoji",
	load() {
		loading ??= io(import("emojilib")).then((m) => {
			const lib = m.default as Record<string, string[]>
			data = Object.entries(lib).map(([e, words]) => [e, words.join(" ").replaceAll("_", " ")])
		})
		loading.catch(() => {
			loading = undefined // failed (offline): try again next time
		})
		return loading
	},
	search(query, limit) {
		return rank(data ?? [], query.trim().toLowerCase(), ([, words]) => words, limit).map(([e, words]) => ({
			ref: `emoji:${e}`,
			label: words.split(" ", 4).join(" "),
		}))
	},
	draw(ctx, name, x, y, size) {
		ctx.font = `${size}px ${FONT}`
		ctx.textAlign = "center"
		ctx.textBaseline = "middle"
		ctx.fillText(name, x, y + size * 0.06, size * 1.5) // one emoji; whatever else a link carries stays small
		return true
	},
}
