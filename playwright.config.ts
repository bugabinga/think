import { defineConfig, devices } from "@playwright/test"

/** End-to-end tests run against the production server binary: `mise run e2e` builds it first. */
const port = Number(process.env.E2E_PORT ?? 4791)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("E2E_PORT must be 1..65535")
const addr = `127.0.0.1:${port}`
const baseURL = `http://${addr}`
export default defineConfig({
	testDir: "e2e",
	outputDir: "build/test-results", // all output under build/
	fullyParallel: true,
	workers: "100%", // the tests run on a clock of their own: a busy machine slows them, never fails them
	forbidOnly: true,
	reporter: [["list"]],
	use: {
		baseURL,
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
		// Only the server process owns temporary data, not config readers or workers.
		command: `
			dir=$(mktemp -d "\${TMPDIR:-/tmp}/think-e2e-XXXXXX") || exit 1
			trap 'rm -rf "$dir"' EXIT
			trap 'exit 143' TERM
			export THINK_DATA="$dir"
			${process.env.E2E_SERVER ?? "build/think"}
		`,
		gracefulShutdown: { signal: "SIGTERM", timeout: 12_000 },
		env: { THINK_ADDR: addr },
		url: baseURL,
		reuseExistingServer: false,
	},
})
