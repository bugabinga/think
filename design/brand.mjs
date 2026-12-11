import { mkdir, readFile, writeFile } from "node:fs/promises"
import { chromium } from "playwright"

const source = new URL("./think-swing.svg", import.meta.url)
const output = new URL("../docs/brand/", source)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined })
try {
	await mkdir(output, { recursive: true })
	const page = await browser.newPage({ reducedMotion: "reduce", colorScheme: "light" })
	await page.goto(source.href)
	for (const theme of ["light", "dark"]) {
		await page.emulateMedia({ colorScheme: theme })
		await writeFile(
			new URL(`swing-${theme}.png`, output),
			await page.locator("svg").screenshot({ omitBackground: true }),
		)
	}

	// At tab size a literal reduction loses the eyes and thread. Keep their centres,
	// increase optical weight, and crop the presentation padding. No animation in tabs.
	const favicon = await page.evaluate(() => {
		const svg = document.documentElement.cloneNode(true)
		const style = svg.querySelector("style")
		const palette = Array.from(document.querySelector("style").sheet.cssRules).filter(
			(rule) => rule.selectorText === "svg" || rule.conditionText?.includes("prefers-color-scheme"),
		)
		style.textContent = `\n${palette.map((rule) => rule.cssText).join("\n")}\n`
		svg.setAttribute("viewBox", "8 -40 198 198")
		svg.setAttribute("width", "32")
		svg.setAttribute("height", "32")
		svg.querySelector(".candidate").remove()
		svg.querySelector(".thread").setAttribute("stroke-width", "8")
		for (const node of svg.querySelectorAll("circle"))
			node.setAttribute("r", node.closest(".eyes") ? "9" : "13")
		return new XMLSerializer().serializeToString(svg).replace(/^[\t ]+\n/gm, "")
	})
	await writeFile(new URL("../public/icon.svg", source), `${favicon}\n`)

	const font = await readFile(
		new URL(
			"../node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2",
			source,
		),
	)
	await page.goto("about:blank")
	await page.setViewportSize({ width: 1280, height: 640 })
	await page.setContent(`<style>
		@font-face { font-family: Space; src: url(data:font/woff2;base64,${font.toString("base64")}) format("woff2"); font-weight: 300 700 }
		* { box-sizing: border-box } body { margin: 0; background: #171d1c; color: #e6e9e3; font-family: Space; }
		main { height: 640px; display: flex; align-items: center; justify-content: center; gap: 55px; }
		svg { width: 344px; height: auto; } h1 { margin: 0; font-size: 136px; line-height: 1; letter-spacing: -.075em; font-weight: 500; }
		p { font-size: 31px; margin: 20px 0 0; color: #b4c7c1; line-height: 1.3; }
	</style><main>${await readFile(source, "utf8")}<section><h1>think</h1><p>A canvas for connected ideas.</p></section></main>`)
	await page.evaluate(() => document.fonts.ready)
	await writeFile(new URL("social-preview.png", output), await page.screenshot())
} finally {
	await browser.close()
}
