/**
 * Renders untrusted markdown (notes may come from a share link) to safe HTML. Raw HTML in the source is
 * shown as text, never parsed; DOMPurify then guards the generated HTML (e.g. javascript: links).
 * The libraries load on first use.
 */
let lib: Promise<(md: string) => string> | undefined

const esc = (s: string) =>
	s.replace(
		/[&<>"']/g,
		(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
	)

export function markdown(md: string): Promise<string> {
	lib ??= Promise.all([import("marked"), import("dompurify")]).then(([{ Marked }, { default: purify }]) => {
		const marked = new Marked({
			gfm: true,
			breaks: true,
			renderer: { html: ({ text }) => esc(text) },
		})
		purify.addHook("afterSanitizeAttributes", (node) => {
			if (node.tagName === "A") {
				node.setAttribute("target", "_blank")
				node.setAttribute("rel", "noopener noreferrer nofollow")
			}
		})
		return (src: string) => purify.sanitize(marked.parse(src, { async: false }), { FORBID_TAGS: ["img"] }) // no remote images: no tracking
	})
	return lib.then((render) => render(md))
}
