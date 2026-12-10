import { defineConfig, devices } from "@playwright/test"

/** End-to-end tests run against the production server: `mise run e2e` builds it first. */
const port = 4791
export default defineConfig({
	testDir: "e2e",
	fullyParallel: true,
	forbidOnly: true,
	reporter: [["list"]],
	use: {
		baseURL: `http://127.0.0.1:${port}`,
		trace: "off",
		launchOptions: { executablePath: process.env.CHROMIUM || undefined },
	},
	projects: [
		{ name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1200, height: 800 } } },
		{ name: "phone", use: { ...devices["Pixel 7"] }, testMatch: /touch/ },
	],
	webServer: {
		command: process.env.E2E_SERVER ?? `vite preview --port ${port} --strictPort`,
		url: `http://127.0.0.1:${port}`,
		reuseExistingServer: false,
	},
})
