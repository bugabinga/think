import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defineConfig, devices } from "@playwright/test"

/** End-to-end tests run against the production server binary: `mise run e2e` builds it first. */
const port = 4791
export default defineConfig({
	testDir: "e2e",
	outputDir: "build/test-results", // all output under build/
	fullyParallel: true,
	workers: "100%", // the tests run on a clock of their own: a busy machine slows them, never fails them
	forbidOnly: true,
	reporter: [["list"]],
	use: {
		baseURL: `http://127.0.0.1:${port}`,
		trace: "off",
		launchOptions: { executablePath: process.env.CHROMIUM || undefined },
	},
	projects: [
		{
			name: "desktop",
			use: { ...devices["Desktop Chrome"], viewport: { width: 1200, height: 800 } },
			testIgnore: /touch/,
		},
		{ name: "phone", use: { ...devices["Pixel 7"] }, testMatch: /touch/ },
	],
	webServer: {
		command: process.env.E2E_SERVER ?? `build/think`,
		env: { THINK_ADDR: `127.0.0.1:${port}`, THINK_DATA: mkdtempSync(join(tmpdir(), "think-e2e-")) },
		url: `http://127.0.0.1:${port}`,
		reuseExistingServer: false,
	},
})
