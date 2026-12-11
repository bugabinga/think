import "@fontsource-variable/space-grotesk"
import "./styles.css"
import { App } from "./app"
import type { View } from "./core/doc"
import { STEP } from "./core/physics"
import { whenIconsLoad } from "./icons"
import { Input } from "./input"
import { io, quiet } from "./io"
import { startSession } from "./session"
import { FONT_PATIENCE } from "./timing"
import { Cards } from "./ui/cards"
import { $, h, iconButton, svg } from "./ui/dom"
import { Finder } from "./ui/find"
import { FIND, FIT, HELP, REDO, SHARE, TRASH, TUNE, UNDO } from "./ui/icons"
import { Namer } from "./ui/namer"
import { renderPanel } from "./ui/panel"
import { Sheet } from "./ui/sheet"
import { loadTuning, tunePanel } from "./ui/tune"
import { FONT, measure, Renderer } from "./view/render"
import { onThemeChange, palette } from "./view/theme"

const app = new App(measure, import.meta.env.DEV ? loadTuning() : {})
const renderer = new Renderer($<HTMLCanvasElement>("canvas"), app, palette())
const input = new Input(app, renderer, $("trash"))
const sheet = new Sheet($("sheet"), app)
const namer = new Namer(app, renderer)
const panel = $("panel")
const hint = $("hint")
const undoBtn = $<HTMLButtonElement>("undo")
const redoBtn = $<HTMLButtonElement>("redo")
const fitBtn = $<HTMLButtonElement>("fit")
// expose for end-to-end tests and debugging
Object.assign(window, { think: { app, renderer, quiet } }) // for tests, and the curious

for (const [id, glyph] of [
	["undo", UNDO],
	["redo", REDO],
	["share", SHARE],
	["fit", FIT],
	["find-btn", FIND],
	["help-btn", HELP],
	["trash", TRASH],
] as const)
	$(id).append(svg(glyph))

/* finding: the matches are selected, and shown */
const finder = new Finder(app, (nodes) => app.showAll(renderer.w, renderer.h, nodes))
$("toast").before(finder.el)
input.onFind = $("find-btn").onclick = () => finder.open()

/* side cards: gestures, and physics tuning in development builds */
const cards = new Cards(renderer.canvas)
const help = $("help")
cards.add(help)
input.onHelp = $("help-btn").onclick = () => cards.toggle(help) && $("help-close").focus() // read on, or close
$("help-close").onclick = () => {
	cards.close()
	$("help-btn").focus()
}
if (import.meta.env.DEV) {
	const tune = h("div", { class: "card glass", hidden: true })
	document.body.append(tune)
	cards.add(tune)
	tunePanel(tune, app)
	$("help-btn").after(iconButton(TUNE, "Physics tuning", () => cards.toggle(tune), { class: "" }))
}

/* keep the node being edited clear of the sheet: pan it to the middle of the free side, and back after */
let panBack: { x: number; y: number; ax: number; ay: number } | null = null
sheet.onClose = () => {
	const v = app.view
	if (panBack && v.x === panBack.ax && v.y === panBack.ay) {
		v.x = panBack.x
		v.y = panBack.y
		app.moved()
	}
	panBack = null
}
let shownAt: View | null = null // the view as the sheet last left it
sheet.onShow = (i, s, again) => {
	const { view } = app
	// grown again, it follows its node only while the view is its own: a pan of yours stays
	if (again && (!shownAt || view.x !== shownAt.x || view.y !== shownAt.y || view.z !== shownAt.z)) return
	keepClear(i, s)
	shownAt = { ...view }
}
function keepClear(i: number, s: DOMRect) {
	const { g, view } = app
	const { w, h } = renderer
	const x = (g.x[i] - view.x) * view.z + w / 2
	const y = (g.y[i] - view.y) * view.z + h / 2
	const rx = g.hw[i] * view.z + 16
	const ry = g.hh[i] * view.z + 16
	const side = s.left > w / 3 // sheet on the right, else at the bottom
	const right = side ? s.left : w
	// the selection toolbar sits over the bottom of the free side: the node goes above it too
	const p = panel.getBoundingClientRect()
	const bottom = Math.min(side ? h : s.top, panel.classList.contains("show") && p.left < right ? p.top : h)
	const top = 60 // below the corner buttons
	if (x + rx < right && y + ry < bottom && y - ry > top) return
	const before = { x: view.x, y: view.y }
	if (x + rx > right) view.x = g.x[i] - (right / 2 - w / 2) / view.z
	if (y + ry > bottom || y - ry < top) view.y = g.y[i] - ((top + bottom) / 2 - h / 2) / view.z
	panBack = { x: panBack?.x ?? before.x, y: panBack?.y ?? before.y, ax: view.x, ay: view.y }
	app.moved()
}
fitBtn.onclick = () => app.showAll(renderer.w, renderer.h)
undoBtn.onclick = () => app.undo()
redoBtn.onclick = () => app.redo()
/* Enter or a double tap opens the selected node in the sheet; typing on an untitled one names it in place */
input.onOpen = namer.onOpen = () => sheet.show()
/* a clicked button gives focus back: Enter and Space belong to the canvas again */
addEventListener("click", (e) => {
	// the toolbar rebuilds as it clicks: what holds focus now may be the button's successor
	const f = document.activeElement as HTMLElement | null
	if (e.detail > 0 && f?.closest("button") && !f.closest(".sheet")) f.blur()
})
input.onName = (i, text) => {
	if (!sheet.open) return namer.open(i, text)
	if (text) app.setTitle(i, text) // the sheet is open: its title field takes the name
	sheet.show()
}

app.listen(() => {
	renderPanel(panel, app, renderer.pal, () => sheet.toggle())
	sheet.sync()
	hint.classList.toggle("show", app.empty)
	undoBtn.disabled = !app.history.canUndo
	redoBtn.disabled = !app.history.canRedo
	$("find-btn").hidden = app.g.nodeCount < 12 // worth looking for
})

onThemeChange(() => {
	renderer.setPalette(palette())
	app.emit(false)
})
// a title in a script whose font subset arrives later was measured in a fallback font; the browser also
// says "done" again for faces long loaded, as text is typed: nothing new then, nothing to measure
const loadedFaces = () => [...document.fonts].filter((f) => f.status === "loaded").length
let faces = loadedFaces()
document.fonts.addEventListener("loadingdone", () => {
	const now = loadedFaces()
	if (now === faces) return
	faces = now
	renderer.remeasure()
	const wider = app.refit()
	if (wider.length) app.wake(wider) // they may now overlap: only around them
})
whenIconsLoad(() => {
	app.dirty = true
})
addEventListener("resize", () => renderer.resize())
renderer.resize()

/* frame loop: fixed-step physics while awake, redraw when something changed */
let last = performance.now()
let acc = 0
/** Steps as much time as passed, in at most ~6 ms: a heavy canvas moves in slow motion rather than stalling. */
function physics(dt: number) {
	acc += dt
	let n = 0
	for (const end = performance.now() + 6; acc >= STEP && (n === 0 || performance.now() < end); n++) {
		app.sim.step(STEP)
		acc -= STEP
	}
	if (acc >= STEP) acc = 0
	return n > 0 && app.sim.settled()
}
/** Reduced motion: steps out of sight, up to 30 ms (or 5 s of layout) a frame, until settled. */
function physicsUnseen() {
	acc = 0
	for (let n = 0, end = performance.now() + 30; n < 600 && performance.now() < end; n++) {
		app.sim.step(STEP)
		if (app.sim.settled()) return true
	}
	return false
}
const reduced = matchMedia("(prefers-reduced-motion: reduce)")
function frame(t: number) {
	requestAnimationFrame(frame)
	const dt = Math.min(0.05, (t - last) / 1000)
	last = t
	if (app.awake) {
		const unseen = reduced.matches && !app.dragging
		const rest = unseen ? physicsUnseen() : physics(dt)
		if (app.dragging) {
			input.refreshDrag()
			app.sim.stir(app.selNodes)
		}
		if (!unseen || rest) {
			app.keepInView(renderer.w, renderer.h, unseen ? 1 : 0.1) // unseen, it gets there at once
			app.dirty = true
		}
		if (rest && !app.dragging) {
			app.awake = false
			app.follow = []
			app.sim.unplant()
			app.sim.freeze()
			app.g.vx.fill(0)
			app.g.vy.fill(0)
			session.settled() // somewhere new
		}
	}
	if (renderer.animating) app.dirty = true
	if (app.dirty) {
		app.dirty = false
		renderer.draw(t)
		namer.place()
		if (fitBtn.hidden === renderer.lost) fitBtn.hidden = !renderer.lost
	}
}

const session = startSession(app)
requestAnimationFrame(frame)
// titles are measured in the font they are drawn in: loaded first (a stylesheet loads a face only once
// a page draws with it), and not waited for if stuck
const font = io(Promise.all([document.fonts.load(FONT), document.fonts.ready]))
Promise.race([font, new Promise((done) => setTimeout(done, FONT_PATIENCE))]).then(() => session.start())
