import { expect, test } from "@playwright/test"

test("one MCP endpoint edits the invited room, not the last room opened", async ({
	page,
	request,
	baseURL,
}) => {
	if (!baseURL || new URL(baseURL).hostname !== "127.0.0.1") throw new Error("local server required")
	async function open() {
		const created = await request.post("/api/rooms", { data: { nodes: {}, links: {} } })
		expect(created.status()).toBe(201)
		const { token } = await created.json()
		const link = `${baseURL}/?live=1#r=${token}`
		const { room } = await call("open_room", { link })
		return { room, link }
	}
	async function call(name: string, args: Record<string, unknown>) {
		const res = await request.post("/mcp", {
			data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
		})
		expect(res.ok()).toBe(true)
		const { result } = await res.json()
		expect(result.isError).not.toBe(true)
		return result.structuredContent
	}
	const first = await open()
	const second = await open()
	await page.goto(first.link)
	await page.waitForFunction(() => window.think?.app.ready)
	const patch = {
		requestId: "add-dependency",
		create: { checkout: { title: "Checkout" }, pay: { title: "Payment" } },
		connect: [{ from: "$checkout", to: "$pay", kind: "depends" }],
	}
	await call("preview", { room: first.room, ...patch })
	expect((await call("search", { room: first.room })).nodes).toHaveLength(0)
	const applied = await call("apply", { room: first.room, ...patch })
	await expect.poll(() => page.evaluate(() => window.think.app.doc().links.length)).toBe(1)
	const headers = { Authorization: `Bearer ${first.room}` }
	const view = await request.post("/api/agent/neighbourhood", {
		headers,
		data: { nodeId: applied.createdNodes.pay, kind: "depends", direction: "in" },
	})
	expect((await view.json()).nodes.map((n: { title: string }) => n.title).sort()).toEqual([
		"Checkout",
		"Payment",
	])
	expect((await call("search", { room: second.room })).nodes).toHaveLength(0)
	expect((await request.post("/api/agent/search", { data: {} })).status()).toBe(404)
	expect(
		(
			await request.post("/api/agent/apply", {
				headers: { ...headers, Origin: "https://other.invalid" },
				data: patch,
			})
		).status(),
	).toBe(403)
	const guide = await request.get("/llms.txt")
	expect(guide.headers()["content-type"]).toMatch(/^text\/plain/)
	const schema = await request.get("/api/agent/schema/apply")
	expect((await schema.json()).required).toContain("requestId")
})
