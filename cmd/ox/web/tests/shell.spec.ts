import type { Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

test.use({ scene: { workspaces: [] } });

const sent = (page: Page, method: string) =>
  page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/rpc" &&
      request.postDataJSON()?.method === method,
  );

const sessions = (page: Page) => page.getByRole("navigation", { name: "Sessions" });

test("connects through the relay and loads the listing and catalog", async ({ page }) => {
  // Hold the listing request until the shell has shown its loading state,
  // then let the real relay and stand-in answer it.
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/rpc")
      requests.push(request.postDataJSON().method);
  });
  const listingGate = Promise.withResolvers<void>();
  await page.route(
    (url) => url.pathname === "/rpc",
    async (route) => {
      if (route.request().postDataJSON()?.method === "workspace/list") await listingGate.promise;
      await route.continue();
    },
  );
  const listing = sent(page, "workspace/list");
  const catalog = sent(page, "harness/list");
  try {
    await page.goto("/");
    await Promise.all([listing, catalog]);
    await expect(sessions(page)).toHaveAttribute("aria-busy", "true");
  } finally {
    listingGate.resolve();
  }
  await expect(sessions(page)).toHaveAttribute("aria-busy", "false");
  await expect(sessions(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();
  expect(requests.filter((method) => method.startsWith("openrouter/") || method.startsWith("iphone/"))).toEqual([]);
  const title = page.getByRole("heading", { name: "Ox" });
  const emptyState = page.getByRole("heading", { name: "No Session Selected" });
  if (test.info().project.name === "desktop") {
    await expect(title).toBeVisible();
    await expect(emptyState).toBeVisible();
    await expect(page.getByRole("separator", { name: "Resize Sidebar" })).toHaveAttribute("aria-valuenow", "280");
    await expect(page.getByRole("separator", { name: "Resize Inspector" })).toHaveCount(0);
  } else {
    await expect(title).toHaveCount(0);
    await expect(emptyState).toHaveCount(0);
    await expect(page.getByRole("separator")).toHaveCount(0);
  }
});
