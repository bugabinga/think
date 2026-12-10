type Attrs = Record<string, string | number | boolean | ((e: Event) => void) | undefined>
type Child = Node | string | false | null | undefined

/** Creates an element: attributes, `on*` listeners, then children. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]) {
	const el = document.createElement(tag)
	for (const [k, v] of Object.entries(attrs)) {
		if (v === undefined || v === false) continue
		if (typeof v === "function") el.addEventListener(k.slice(2), v)
		else if (k === "style") el.style.cssText = String(v)
		else el.setAttribute(k, v === true ? "" : String(v))
	}
	for (const c of children) if (c) el.append(c)
	return el
}

/** Parses trusted, static SVG markup. */
export function svg(markup: string): SVGElement {
	const t = document.createElement("template")
	t.innerHTML = markup.trim()
	return t.content.firstElementChild as SVGElement
}

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
