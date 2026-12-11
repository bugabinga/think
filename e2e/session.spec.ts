import { deflateRawSync } from "node:zlib"
import { type BrowserContext, expect, type Page, test } from "@playwright/test"
import { SAVE_DELAY, VIEW_SAVE_EVERY } from "../src/timing"
import { at, FRAME, hearing, open, place, ready, saved, settle, state, tick } from "./helpers"

/** Titles of the canvas stored in this origin's IndexedDB. */
const stored = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<string[]>((done) => {
				const req = indexedDB.open("keyval-store")
				req.onsuccess = () => {
					const get = req.result.transaction("keyval").objectStore("keyval").get("think-doc")
					get.onsuccess = () => done((get.result?.nodes ?? []).map((n: unknown[]) => n[5] ?? ""))
				}
			}),
	)

/** Own canvas of titled nodes, saved. */
async function canvas(page: Page, titles: string[]) {
	await page.evaluate((titles) => {
		const { app } = window.think
		titles.forEach((t, i) => {
			app.setTitle(app.addNode(i * 120, 0), t)
		})
		app.select([])
	}, titles)
	await saved(page)
	expect(await stored(page)).toEqual(titles)
}

/** A share link to a canvas made in a separate browser context. */
async function shareOf(context: BrowserContext, titles: string[]) {
	const other = await context.browser()?.newContext({ permissions: ["clipboard-read", "clipboard-write"] })
	if (!other) throw new Error("no browser")
	const page = await other.newPage()
	await open(page)
	await canvas(page, titles)
	await page.locator("#share").click()
	await tick(page, FRAME)
	await expect(page.locator("#toast")).toContainText("Link copied")
	const url = await page.evaluate(() => navigator.clipboard.readText())
	await other.close()
	return new URL(url).hash
}

let errors: string[]
test.beforeEach(async ({ page }) => {
	errors = await open(page)
})
test.afterEach(() => expect(errors).toEqual([]))

test("entry page negotiates only acceptable encodings", async ({ request }) => {
	for (const [accept, encoding] of [
		["gzip;q=0, *;q=1", "identity"],
		["x-not-gzip", "identity"],
		["GZIP;q=0.8, identity;q=0.2", "gzip"],
		["gzip;q=0.2, identity;q=0.8", "identity"],
	]) {
		const res = await request.head("/", { headers: { "Accept-Encoding": accept } })
		expect(res.status()).toBe(200)
		expect(res.headers()["content-encoding"] ?? "identity").toBe(encoding)
	}
	const refused = await request.head("/", { headers: { "Accept-Encoding": "*;q=0" } })
	expect(refused.status()).toBe(406)
})

test("the first change to a shared canvas says it is not saved, and offers to keep it", async ({
	page,
	context,
}) => {
	await canvas(page, ["mine"])
	const hash = await shareOf(context, ["SHARED"])
	await page.evaluate((h) => {
		location.hash = h
	}, hash)
	await tick(page, FRAME)
	await expect(page.locator("#banner")).toBeVisible()
	await page.mouse.click(300, 600)
	await expect(page.locator("#toast")).toContainText("not saved unless you keep it")
	await page.locator("#keep").click()
	await tick(page, FRAME)
	await expect(page.locator("#toast")).toContainText("replaces your own canvas (1 node)")
	await page.getByRole("button", { name: "Replace mine" }).click()
	await saved(page)
	await expect(page.locator("#banner")).toBeHidden()
	expect(await stored(page)).toEqual(["SHARED", ""])
	// keeping replaced your own canvas: it is the oldest undo step, under the edits made to the share
	for (const [key, titles] of [
		["Control+z", ["SHARED"]],
		["Control+z", ["mine"]],
		["Control+Shift+z", ["SHARED"]],
	] as const) {
		await page.keyboard.press(key)
		await saved(page)
		expect(await stored(page)).toEqual(titles)
	}
})

test("opening a share in a tab with undo history changes nothing, so warns of nothing", async ({
	page,
	context,
}) => {
	await canvas(page, ["mine"])
	await place(page, [[300, 600]])
	const hash = await shareOf(context, ["SHARED"])
	await page.evaluate((h) => {
		location.hash = h
	}, hash)
	await tick(page, FRAME)
	await expect(page.locator("#banner")).toBeVisible()
	await settle(page) // a settle is not a change
	await expect(page.locator("#toast")).not.toContainText("not saved")
	await page.locator("#back").click()
	await expect(page.locator("#toast")).not.toHaveClass(/show/)
})

test("leaving and re-entering a share quickly never saves it as your own", async ({ page, context }) => {
	await canvas(page, ["mine", "also mine"])
	const hash = await shareOf(context, ["SHARED"])
	await page.evaluate((h) => {
		location.hash = h
	}, hash)
	await tick(page, FRAME)
	await expect(page.locator("#banner")).toBeVisible()
	await page.evaluate((h) => {
		location.hash = ""
		setTimeout(() => {
			location.hash = h
		}, 0)
	}, hash)
	await tick(page, FRAME) // the timer, and the share loading again
	await expect(page.locator("#banner")).toBeVisible()
	expect(await page.evaluate(() => window.think.app.g.title[0])).toBe("SHARED")
	expect(await stored(page)).toEqual(["mine", "also mine"])
})

test("clearing a pending share link discards its eventual response", async ({ page }) => {
	await canvas(page, ["mine"])
	const path = "/api/shares/AAAAAAAAAAAAAAAA"
	const request = page.waitForRequest(`**${path}`)
	let release!: () => void
	const response = new Promise<void>((done) => {
		release = done
	})
	await page.route(`**${path}`, async (route) => {
		await response
		await route.fulfill({ body: deflateRawSync('{"v":1,"nodes":[],"links":[]}') })
	})
	await page.evaluate(() => {
		location.hash = "#s=AAAAAAAAAAAAAAAA"
	})
	await request
	await page.evaluate(
		() =>
			new Promise<void>((done) => {
				addEventListener("hashchange", () => done(), { once: true })
				location.hash = ""
			}),
	)
	release()
	await saved(page)
	await expect(page.locator("#banner")).toBeHidden()
	expect(await page.evaluate(() => window.think.app.g.title[0])).toBe("mine")
})

/** One read fails; subsequent real transactions (including writes) remain possible. */
function failNextRead() {
	const get = IDBObjectStore.prototype.get
	IDBObjectStore.prototype.get = () => {
		IDBObjectStore.prototype.get = get
		throw new Error("read failed")
	}
}

test("a failed startup read never permits saving over the unseen canvas", async ({ page }) => {
	await canvas(page, ["mine"])
	await page.addInitScript(failNextRead)
	await page.reload()
	await ready(page)
	await expect(page.locator("#toast")).toContainText("not saved")
	await place(page, [[300, 600]])
	await saved(page)
	expect(await stored(page)).toEqual(["mine"])
})

for (const action of ["back", "keep"] as const) {
	test(`failed read on ${action} leaves both canvases intact and locks later saves`, async ({
		page,
		context,
	}) => {
		await canvas(page, ["mine"])
		const hash = await shareOf(context, ["SHARED"])
		await page.goto(hash)
		await expect(page.locator("#banner")).toBeVisible()
		await page.evaluate(failNextRead)
		await page.locator(`#${action}`).click()
		await saved(page)
		expect(new URL(page.url()).hash).toBe(hash)
		await expect(page.locator("#banner")).toBeVisible()
		expect(await page.evaluate(() => window.think.app.g.title[0])).toBe("SHARED")
		await page.locator("#back").click() // a later successful read is not permission to write
		await expect(page.locator("#banner")).toBeHidden()
		expect(await page.evaluate(() => window.think.app.g.title[0])).toBe("mine")
		await place(page, [[300, 600]])
		await saved(page)
		expect(await stored(page)).toEqual(["mine"])
	})
}

test("failed browser Back restores the displayed share URL and keeps its edits", async ({
	page,
	context,
}) => {
	await canvas(page, ["mine"])
	const hash = await shareOf(context, ["SHARED"])
	await page.goto(hash)
	await expect(page.locator("#banner")).toBeVisible()
	await place(page, [[300, 600]])
	await page.evaluate(failNextRead)
	await page.evaluate(() => history.back())
	await expect(page.locator("#toast")).toContainText("could not be read")
	expect(new URL(page.url()).hash).toBe(hash)
	expect((await state(page)).nodes).toHaveLength(2)
	expect(await stored(page)).toEqual(["mine"])
})

function failNextWrite() {
	const put = IDBObjectStore.prototype.put
	IDBObjectStore.prototype.put = function (...args) {
		IDBObjectStore.prototype.put = put
		const req = put.apply(this, args)
		this.transaction.abort()
		return req
	}
}

test("opening a share cannot discard local edits when their write fails", async ({ page, context }) => {
	await canvas(page, ["mine"])
	const hash = await shareOf(context, ["SHARED"])
	await page.evaluate(failNextWrite)
	await page.evaluate((hash) => {
		const { app } = window.think
		app.setTitle(app.addNode(200, 0), "unsaved")
		location.hash = hash
	}, hash)
	await expect(page.locator("#toast")).toContainText("Staying on your canvas")
	expect(new URL(page.url()).hash).toBe("")
	await expect(page.locator("#banner")).toBeHidden()
	expect(await stored(page)).toEqual(["mine"])
	await saved(page)
	expect(await stored(page)).toEqual(["mine", "unsaved"])
})

test("a failed Keep preserves the link and edits for retry", async ({ page, context }) => {
	await canvas(page, ["mine"])
	const hash = await shareOf(context, ["SHARED"])
	await page.goto(hash)
	await expect(page.locator("#banner")).toBeVisible()
	await place(page, [[300, 600]])
	await page.evaluate(failNextWrite)
	const keep = async () => {
		await page.locator("#keep").click()
		await page.getByRole("button", { name: "Replace mine" }).click()
		await saved(page)
	}
	await keep()
	await expect(page.locator("#toast")).toContainText("Could not keep")
	expect(new URL(page.url()).hash).toBe(hash)
	await expect(page.locator("#banner")).toBeVisible()
	expect(await stored(page)).toEqual(["mine"])
	await keep()
	expect(new URL(page.url()).hash).toBe("")
	await expect(page.locator("#banner")).toBeHidden()
	expect(await stored(page)).toEqual(["SHARED", ""])
})

test("a tab that changed nothing does not overwrite another tab's work", async ({ page, context }) => {
	await canvas(page, ["one"])
	const other = await context.newPage()
	await open(other)
	expect(await other.evaluate(() => window.think.app.g.nodeCount)).toBe(1)
	await other.evaluate(() => {
		const { app } = window.think
		app.setTitle(app.addNode(200, 0), "two")
	})
	await saved(other)
	expect(await stored(page)).toEqual(["one", "two"])
	// the first tab goes to the background: it must not save its stale canvas
	await page.evaluate(() => {
		Object.defineProperty(document, "hidden", { value: true, configurable: true })
		document.dispatchEvent(new Event("visibilitychange"))
		dispatchEvent(new Event("pagehide"))
	})
	await tick(page, SAVE_DELAY)
	expect(await stored(page)).toEqual(["one", "two"])
})

test("an idle tab follows another tab's saves, so its own next change keeps them", async ({
	page,
	context,
}) => {
	await canvas(page, ["one"])
	const other = await context.newPage()
	await open(other)
	await other.evaluate(() => {
		const { app } = window.think
		app.setTitle(app.addNode(200, 0), "two")
	})
	await hearing(page, () => saved(other))
	expect(await page.evaluate(() => window.think.app.g.nodeCount)).toBe(2)
	await page.evaluate(() => {
		const { app } = window.think
		app.setTitle(app.addNode(400, 0), "three")
	})
	await saved(page)
	expect(await stored(page)).toEqual(["one", "two", "three"])
})

test("a tab still settling never saves its layout over a newer save from another tab", async ({
	page,
	context,
}) => {
	await canvas(page, ["one"])
	const other = await context.newPage()
	await open(other)
	await other.evaluate(() => {
		const { app } = window.think
		const two = app.addNode(60, 40)
		app.setTitle(two, "two")
		app.link([two], 0) // linked: the layout moves for a while
	})
	await hearing(page, () => saved(other))
	expect(await other.evaluate(() => window.think.app.awake)).toBe(true)
	// the other tab's loads now hang: it hears the next save, and cannot take it up yet
	await other.evaluate(() => {
		IDBObjectStore.prototype.get = () => ({}) as IDBRequest
	})
	await page.evaluate(() => {
		const { app } = window.think
		app.setTitle(app.addNode(400, 0), "three")
	})
	await tick(page, SAVE_DELAY, { stuck: true })
	expect(await stored(page)).toEqual(["one", "two", "three"])
	expect(await other.evaluate(() => window.think.app.awake)).toBe(true)
	await other.emulateMedia({ reducedMotion: "reduce" }) // settles out of sight: quicker
	for (let k = 0; k < 120 && (await other.evaluate(() => window.think.app.awake)); k++)
		await tick(other, 30 * FRAME, { stuck: true })
	expect(await other.evaluate(() => window.think.app.awake), "settled").toBe(false)
	expect(await stored(page)).toEqual(["one", "two", "three"])
})

test("a save from another tab mid-gesture is followed once the gesture ends", async ({ page, context }) => {
	await canvas(page, ["one"])
	const other = await context.newPage()
	await open(other)
	await page.evaluate(() => {
		window.think.app.dragging = true // a swipe that cuts nothing, say
	})
	await other.evaluate(() => {
		const { app } = window.think
		app.setTitle(app.addNode(200, 0), "two")
	})
	await hearing(page, () => saved(other))
	expect(await page.evaluate(() => window.think.app.g.nodeCount)).toBe(1) // not over a gesture
	await page.evaluate(() => {
		const { app } = window.think
		app.dragging = false
		app.emit(false) // as a gesture ends
	})
	await tick(page, FRAME)
	expect(await page.evaluate(() => window.think.app.g.nodeCount)).toBe(2)
})

test("two open tabs go quiet after an edit, and the editing tab keeps its undo", async ({
	page,
	context,
}) => {
	await canvas(page, ["one"])
	const other = await context.newPage()
	await open(other)
	await page.evaluate(() => {
		const { app } = window.think
		app.link([app.addNode(60, 40)], 0) // linked: the layout moves, then settles
	})
	await hearing(other, () => saved(page))
	expect(await other.evaluate(() => window.think.app.g.nodeCount)).toBe(2)
	await settle(page)
	await saved(page) // the settled layout
	// from here, neither tab writes: and a tab tells the other only of what it wrote
	const writes = (p: Page) =>
		p.evaluate(() => {
			const w = window as unknown as { writes?: number }
			if (w.writes === undefined) {
				w.writes = 0
				const put = IDBObjectStore.prototype.put
				IDBObjectStore.prototype.put = function (...args) {
					;(w.writes as number)++
					return put.apply(this, args)
				}
			}
			return w.writes
		})
	const before = [await writes(page), await writes(other)]
	for (let k = 0; k < 3; k++) {
		await tick(page, VIEW_SAVE_EVERY)
		await tick(other, VIEW_SAVE_EVERY)
	}
	expect([await writes(page), await writes(other)]).toEqual(before)
	expect(await page.evaluate(() => window.think.app.history.canUndo)).toBe(true)
})

test("a reload shows the layout exactly as it was left", async ({ page }) => {
	await page.evaluate(() => {
		const { app } = window.think
		const ids = [0, 1, 2, 3, 4, 5].map((k) => app.addNode(k * 90, (k % 2) * 80))
		for (let k = 1; k < ids.length; k++) app.link([ids[k]], ids[k - 1])
	})
	await settle(page)
	await saved(page) // the settled layout
	const where = () => page.evaluate(() => window.think.app.doc().nodes.map((n) => [n[1], n[2]]))
	const before = await where()
	await page.reload()
	await ready(page)
	expect((await state(page)).nodes).toHaveLength(6)
	await tick(page, VIEW_SAVE_EVERY) // a while: nothing moves
	expect(await where()).toEqual(before)
})

test("a view zoomed and left alone is there after a reload", async ({ page }) => {
	await canvas(page, ["one"])
	await page.mouse.move(600, 400)
	await page.mouse.wheel(0, 600)
	const z = await page.evaluate(() => window.think.app.view.z)
	expect(z).toBeLessThan(0.9)
	await tick(page, VIEW_SAVE_EVERY) // the view's own save
	await page.reload()
	await ready(page)
	expect((await state(page)).nodes).toHaveLength(1)
	expect(await page.evaluate(() => window.think.app.view.z)).toBeCloseTo(z, 3)
})

test("a tab whose view only moved still follows another tab's saves", async ({ page, context }) => {
	await canvas(page, ["one"])
	const other = await context.newPage()
	await open(other)
	await page.mouse.move(600, 400)
	await page.mouse.wheel(0, 300)
	await other.evaluate(() => {
		const { app } = window.think
		app.setTitle(app.addNode(200, 0), "two")
	})
	await hearing(page, () => saved(other))
	expect(await page.evaluate(() => window.think.app.g.nodeCount)).toBe(2)
})

test("Delete and Escape still work after clicking a toolbar button", async ({ page }) => {
	const [a] = await place(page, [[600, 400]])
	const p = await at(page, a)
	await page.getByRole("button", { name: "Magenta" }).click()
	await page.keyboard.press("Escape")
	expect(await page.evaluate(() => window.think.app.selNodes.size)).toBe(0)
	await page.mouse.click(p.x, p.y)
	await page.getByRole("button", { name: "Magenta" }).click()
	await page.keyboard.press("Delete")
	expect(await page.evaluate(() => window.think.app.g.nodeCount)).toBe(0)
})

test("Enter after clicking a colour opens the node, not the colour again", async ({ page }) => {
	await place(page, [[600, 400]])
	await page.getByRole("button", { name: "Blue" }).click()
	const depth = await page.evaluate(() => window.think.app.history.depth)
	await page.keyboard.press("Enter")
	await expect(page.locator("#sheet")).toBeVisible()
	expect(await page.evaluate(() => window.think.app.history.depth)).toBe(depth)
})

test("the sheet follows undo of a note", async ({ page }) => {
	await place(page, [[600, 400]])
	await page.keyboard.press("Enter") // opens it
	await page.locator("#sheet .md").click()
	await page.locator("#sheet textarea").fill("my note")
	await page.locator("#sheet .title").focus() // blur the editor
	await expect(page.locator("#sheet .md")).toContainText("my note")
	await page.getByRole("button", { name: "Undo" }).click()
	await expect(page.locator("#sheet .md")).not.toContainText("my note")
})

test("leaving an edited share says the changes were not kept, and can return to them", async ({
	page,
	context,
}) => {
	await canvas(page, ["mine"])
	const hash = await shareOf(context, ["SHARED"])
	await page.evaluate((h) => {
		location.hash = h
	}, hash)
	await tick(page, FRAME)
	await expect(page.locator("#banner")).toBeVisible()
	await place(page, [[300, 600]])
	await page.keyboard.press("Enter")
	await page.locator("#sheet .title").fill("edit")
	await page.keyboard.press("Escape")
	await page.locator("#back").click()
	await tick(page, FRAME)
	await expect(page.locator("#banner")).toBeHidden()
	await expect(page.locator("#toast")).toContainText("not kept")
	const titles = () => page.evaluate(() => window.think.app.g.title.filter(Boolean).sort())
	expect(await titles()).toEqual(["mine"])
	await page.locator("#toast .act").click()
	await saved(page)
	await expect(page.locator("#banner")).toBeVisible()
	expect(await titles()).toEqual(["SHARED", "edit"])
	expect(await stored(page)).toEqual(["mine"]) // never saved over yours
})
