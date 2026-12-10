import { defineConfig } from "vitest/config"

export default defineConfig({
	build: {
		outDir: "server/dist",
		emptyOutDir: true,
		target: "es2023",
		assetsInlineLimit: 0,
	},
	test: {
		include: ["test/**/*.test.ts"],
		testTimeout: 60_000,
	},
})
