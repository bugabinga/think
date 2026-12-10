import "@fontsource-variable/space-grotesk"
import "./styles.css"
import { App } from "./app"
import { STEP } from "./core/physics"
import { whenIconsLoad } from "./icons"
import { Input } from "./input"
import { loadLocal, saveLocal } from "./store"
import { $, h, svg } from "./ui/dom"
import { HELP, REDO, SHARE, TRASH, TUNE, UNDO } from "./ui/icons"
import { renderPanel } from "./ui/panel"
import { Sheet } from "./ui/sheet"
import { loadTuning, tunePanel } from "./ui/tune"
import { measure, Renderer } from "./view/render"
import { onThemeChange, palette } from "./view/theme"

const app = new App(measure, import.meta.env.DEV ? loadTuning() : {})
const renderer = new Renderer($<HTMLCanvasElement>("canvas"), app, palette())
const input = new Input(app, renderer, $("trash"))
const sheet = new Sheet($("sheet"), app)
const panel = $("panel")
const hint = $("hint")
const undoBtn = $<HTMLButtonElement>("undo")
const redoBtn = $<HTMLButtonElement>("redo")
// expose for end-to-end tests and debugging
Object.assign(window, { think: { app, renderer } })

for (const [id, glyph] of [
	["undo", UNDO],
	["redo", REDO],
	["share", SHARE],
	["help-btn", HELP],
	["trash", TRASH],
] as const)
	$(id).append(svg(glyph))

/* side cards: gestures, and physics tuning in development builds */
const cards = [$("help")]
const toggleCard = (card: HTMLElement) => {
	for (const c of cards) c.hidden = c === card ? !c.hidden : true
}
$("help-btn").onclick = () => toggleCard(cards[0])
if (import.meta.env.DEV) {
	const tune = h("div", { class: "card glass", hidden: true })
	document.body.append(tune)
	cards.push(tune)
	tunePanel(tune, app)
	const b = h("button", {
		"aria-label": "Physics tuning",
		title: "Physics tuning",
		onclick: () => toggleCard(tune),
	})
	b.append(svg(TUNE))
	$("help-btn").after(b)
}
for (const c of cards) c.classList.add("glass")
panel.classList.add("glass")
$("sheet").classList.add("glass")
$("trash").classList.add("glass")
$("toast").classList.add("glass")
renderer.canvas.addEventListener("pointerdown", () => {
	for (const c of cards) c.hidden = true
})

undoBtn.onclick = () => app.undo()
redoBtn.onclick = () => app.redo()
addEventListener("keydown", (e) => {
	if (
		e.key === "Enter" &&
		!(e.target as HTMLElement).closest("input,textarea,button,[contenteditable]") &&
		app.selNodes.size === 1
	) {
		e.preventDefault()
		sheet.show()
	}
})

/* persistence: debounced while working, immediately when the page goes away */
let saveTimer = 0
let loaded = false
const save = () => {
	if (loaded) saveLocal(app.doc())
}
addEventListener("pagehide", save)
document.addEventListener("visibilitychange", () => {
	if (document.hidden) save()
})

app.listen(() => {
	renderPanel(panel, app, renderer.pal, () => sheet.toggle())
	sheet.sync()
	hint.classList.toggle("show", app.empty)
	undoBtn.disabled = !app.history.canUndo
	redoBtn.disabled = !app.history.canRedo
	clearTimeout(saveTimer)
	saveTimer = window.setTimeout(save, 400)
})

onThemeChange(() => {
	renderer.setPalette(palette())
	app.emit()
})
whenIconsLoad(() => {
	app.dirty = true
})
addEventListener("resize", () => renderer.resize())
renderer.resize()
document.fonts.ready.then(() => {
	// titles were measured with a fallback font until now
	for (let i = 0; i < app.g.nodeEnd; i++) if (app.g.alive(i)) app.fit(i)
	app.dirty = true
})

/* frame loop: fixed-step physics while awake, redraw when something changed */
let last = performance.now()
let acc = 0
let still = 0
function frame(t: number) {
	requestAnimationFrame(frame)
	const dt = Math.min(0.05, (t - last) / 1000)
	last = t
	if (app.awake) {
		acc += dt
		let n = 0
		let speed = 0
		while (acc >= STEP && n < 8) {
			speed = app.sim.step(STEP)
			acc -= STEP
			n++
		}
		if (n >= 8) acc = 0
		if (app.dragging) {
			input.refreshDrag()
			app.sim.stir()
			still = 0
		} else if (n && (speed < 4 || app.sim.exhausted)) {
			if (++still > 45) {
				app.awake = false
				app.g.vx.fill(0)
				app.g.vy.fill(0)
				save()
			}
		} else if (n) still = 0
		app.dirty = true
	}
	if (renderer.animating) app.dirty = true
	if (app.dirty) {
		app.dirty = false
		renderer.draw(t)
	}
}

loadLocal().then((doc) => {
	if (doc) app.replace(doc)
	loaded = true
	app.emit()
	requestAnimationFrame(frame)
})
