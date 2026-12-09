import { defineConfig } from "@playwright/test";
import { engines, repetitions } from "./report.ts";

export default defineConfig({
  testDir: ".",
  testMatch: "performance.spec.ts",
  globalSetup: "../tests/global-setup.ts",
  outputDir: "../../../../.state/web-profile",
  timeout: 60_000,
  workers: 1,
  retries: 0,
  repeatEach: repetitions,
  reporter: [["list"], ["./performance-reporter.ts"]],
  projects: engines.map((name) => ({ name })),
});
