import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

export default defineConfig({
	testDir: "./tests",
	workers: 1,
	retries: 0,
	use: {
		browserName: "webkit",
		viewport: null,
		hasTouch: true,
		trace: "off",
		launchOptions: {
			executablePath: fileURLToPath(
				new URL("./playwright-ios", import.meta.url),
			),
		},
	},
});
