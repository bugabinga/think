import { expect, it, vi } from "vitest"

vi.mock("marked", () => {
	throw new Error("offline")
})

it("without its libraries a note shows its source, escaped, and the next note tries again", async () => {
	const { markdown } = await import("../src/ui/markdown")
	expect(await markdown("<b>bold</b> & *kept*")).toBe("<pre>&lt;b&gt;bold&lt;/b&gt; &amp; *kept*</pre>")
	expect(await markdown("again")).toBe("<pre>again</pre>")
})
