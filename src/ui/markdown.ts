/** Renders untrusted markdown to sanitised HTML. The libraries load on first use. */
let lib: Promise<(md: string) => string> | undefined

export function markdown(md: string): Promise<string> {
	lib ??= Promise.all([import("marked"), import("dompurify")]).then(([{ marked }, { default: purify }]) => {
		purify.addHook("afterSanitizeAttributes", (node) => {
			if (node.tagName === "A") {
				node.setAttribute("target", "_blank")
				node.setAttribute("rel", "noopener noreferrer nofollow")
			}
		})
		return (src: string) => purify.sanitize(marked.parse(src, { async: false, gfm: true, breaks: true }))
	})
	return lib.then((render) => render(md))
}
