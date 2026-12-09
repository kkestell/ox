import { defineConfig } from "@playwright/test";
import ordinary from "../playwright.config.ts";

export default defineConfig({
  testDir: ".",
  testMatch: "transcript.spec.ts",
  globalSetup: "./global-setup.ts",
  outputDir: "../../../../.state/transcript-profile",
  timeout: 90_000,
  globalTimeout: 600_000,
  workers: 1,
  retries: 0,
  use: { colorScheme: "dark", trace: "retain-on-failure" },
  projects: ordinary.projects!.flatMap((project) =>
    ["production", "profiling"].map((mode) => ({
      ...project,
      name: `${project.name}-${mode}`,
    })),
  ),
});
