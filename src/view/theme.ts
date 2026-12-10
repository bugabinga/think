/** Node colours, in palette order. Index 0 is the default. */
export const COLOR_NAMES = ["Plain", "Accent", "Error", "Local", "Global", "Info", "Focus", "Normal"]

const PALETTES = {
	dark: {
		colors: ["#686868", "#e808e8", "#ec1274", "#9b66f0", "#b086f3", "#9c9bf5", "#7d9e9b", "#ededed"],
		dot: "rgba(237,237,237,.05)",
		link: "#4d5f5d",
		accent: "#e808e8",
		focus: "#7d9e9b",
		error: "#ec1274",
		flow: "rgba(255,255,255,.55)",
		ink: "#ededed",
		inkOnLight: "#121212",
	},
	light: {
		colors: ["#aaaaaa", "#e808e8", "#f2529a", "#a382d5", "#9068cc", "#dbdbfb", "#248883", "#121212"],
		dot: "rgba(18,18,18,.08)",
		link: "#89bab8",
		accent: "#e808e8",
		focus: "#248883",
		error: "#f2529a",
		flow: "rgba(255,255,255,.8)",
		ink: "#ededed",
		inkOnLight: "#121212",
	},
}
export type Palette = (typeof PALETTES)["dark"] & { dark: boolean }

const media = matchMedia("(prefers-color-scheme: dark)")

/** The palette for the system colour scheme. */
export function palette(): Palette {
	const dark = media.matches
	return { ...(dark ? PALETTES.dark : PALETTES.light), dark }
}

export function onThemeChange(f: () => void) {
	media.addEventListener("change", f)
}

export const rgb = (hex: string): [number, number, number] => [
	Number.parseInt(hex.slice(1, 3), 16),
	Number.parseInt(hex.slice(3, 5), 16),
	Number.parseInt(hex.slice(5, 7), 16),
]

/** Mixes a colour toward another by t. */
export const mix = (a: [number, number, number], b: [number, number, number], t: number) =>
	`rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",")})`

/** The ink of the two with more contrast on a background colour (WCAG contrast ratio). */
export function inkOn(bg: string, light: string, dark: string) {
	const key = bg + light + dark
	let ink = inks.get(key)
	if (!ink) {
		const l = luminance(bg)
		ink = (luminance(light) + 0.05) / (l + 0.05) >= (l + 0.05) / (luminance(dark) + 0.05) ? light : dark
		inks.set(key, ink)
	}
	return ink
}
const inks = new Map<string, string>()

/** Relative luminance. */
export function luminance(hex: string) {
	const [r, g, b] = rgb(hex).map((v) => {
		const c = v / 255
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
