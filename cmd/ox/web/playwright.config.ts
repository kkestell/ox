import { defineConfig, type Project } from "@playwright/test";

// Opt-in: one physical Safari foreground, not a browser pool.
const ios: Project[] = process.env.PLAYWRIGHT_IOS_EXECUTABLE
  ? [
      {
        name: "ios",
        workers: 1,
        testMatch: "navigation.spec.ts",
        use: {
          browserName: "webkit",
          launchOptions: { executablePath: process.env.PLAYWRIGHT_IOS_EXECUTABLE },
          viewport: null,
          hasTouch: true,
          trace: "off",
        },
      },
    ]
  : [];

export default defineConfig({
  testDir: "tests",
  globalSetup: "./tests/global-setup.ts",
  fullyParallel: true,
  retries: 0,
  use: { trace: "retain-on-failure" },
  projects: [
    ...ios,
    {
      name: "desktop",
      use: { browserName: "chromium", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
    },
    {
      name: "phone",
      use: {
        browserName: "webkit",
        viewport: { width: 402, height: 778 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
