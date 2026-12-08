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

test("connects through the relay and loads the listing and catalog", async ({ page }) => {
  // Hold the listing request until the shell has shown its loading state,
  // then let the real relay and stand-in answer it.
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
    await expect(page.getByRole("main")).toHaveAttribute("aria-busy", "true");
  } finally {
    listingGate.resolve();
  }
  await expect(page.getByRole("main")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("heading", { name: "Ox" })).toBeVisible();
});
