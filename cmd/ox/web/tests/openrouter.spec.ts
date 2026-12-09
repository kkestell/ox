import type { Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const openSettings = (page: Page) => page.getByRole("button", { name: "Settings" }).click();
const keyField = (page: Page) => settings(page).getByLabel("API Key", { exact: true });
const saveButton = (page: Page) => settings(page).getByRole("button", { name: "Save" });
const saved = (page: Page) => settings(page).getByRole("status", { name: "Key saved" });
const done = (page: Page) => settings(page).getByRole("button", { name: "Done" });
const remove = (page: Page) => settings(page).getByRole("button", { name: "Remove" });

test.describe("without a key", () => {
  test.use({ scene: { workspaces: [], openrouter_key: false } });

  test("opens Settings, saves and removes the key without changing the route", async ({ page }) => {
    const key = "sk-or-v1-example";
    const readGate = Promise.withResolvers<void>();
    const saveGate = Promise.withResolvers<void>();
    const removeGate = Promise.withResolvers<void>();
    const requests: { method: string; params: unknown }[] = [];
    await page.route(
      (url) => url.pathname === "/rpc",
      async (route) => {
        const { method, params } = route.request().postDataJSON();
        requests.push({ method, params });
        if (method === "openrouter/get") await readGate.promise;
        if (method === "openrouter/set") await saveGate.promise;
        if (method === "openrouter/clear") await removeGate.promise;
        await route.continue();
      },
    );
    await page.goto("/");
    const url = page.url();
    try {
      await openSettings(page);
      await expect(settings(page)).toBeVisible();
      await expect(settings(page).getByRole("heading", { name: "OpenRouter" })).toBeVisible();
      await expect(settings(page).getByRole("heading", { name: /pair/i })).toHaveCount(0);
      await expect(settings(page).getByRole("button", { name: /pair/i })).toHaveCount(0);
      await expect(settings(page).getByRole("status")).toHaveText("Loading…");
      await expect(saveButton(page)).toHaveCount(0);
    } finally {
      readGate.resolve();
    }
    await expect(keyField(page)).toHaveAttribute("placeholder", "sk-or-v1-…");
    await expect(keyField(page)).toHaveAttribute("type", "password");
    await expect(keyField(page)).toHaveValue("");
    await expect(saveButton(page)).toBeDisabled();
    await keyField(page).fill("  ");
    await expect(saveButton(page)).toBeDisabled();
    await keyField(page).fill(key);
    await done(page).click();
    await expect(settings(page)).toHaveCount(0);
    await expect(page).toHaveURL(url);
    await openSettings(page);
    await expect(keyField(page)).toHaveValue("");
    await keyField(page).fill(key);
    try {
      await keyField(page).press("Enter");
      await expect(saveButton(page)).toBeDisabled();
      await expect(keyField(page)).toBeDisabled();
      await expect(settings(page)).toBeVisible();
    } finally {
      saveGate.resolve();
    }
    await expect(saved(page)).toBeVisible();
    await expect(saved(page)).toHaveText("••••••••");
    await expect(keyField(page)).toHaveCount(0);
    await expect(settings(page).getByText(key)).toHaveCount(0);
    await expect(remove(page)).toBeEnabled();
    expect(requests.filter((r) => r.method === "openrouter/set")).toEqual([
      { method: "openrouter/set", params: { key } },
    ]);
    await done(page).click();
    await openSettings(page);
    await expect(saved(page)).toBeVisible();
    await expect(saved(page)).toHaveText("••••••••");
    await expect(remove(page)).toBeEnabled();
    await expect(keyField(page)).toHaveCount(0);
    await expect(saveButton(page)).toHaveCount(0);
    try {
      await remove(page).click();
      await expect(remove(page)).toBeDisabled();
      await expect(saved(page)).toBeVisible();
      await expect(done(page)).toBeEnabled();
    } finally {
      removeGate.resolve();
    }
    await expect(keyField(page)).toHaveValue("");
    await expect(saveButton(page)).toBeDisabled();
    expect(requests.filter((r) => r.method === "openrouter/clear")).toEqual([
      { method: "openrouter/clear", params: {} },
    ]);
    await done(page).click();
    await openSettings(page);
    await expect(keyField(page)).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(settings(page)).toHaveCount(0);
    await expect(page).toHaveURL(url);
    expect(requests.filter((r) => r.method.startsWith("remote/"))).toEqual([]);
    expect(requests.filter((r) => r.method === "openrouter/get")).toEqual(
      Array.from({ length: 4 }, () => ({ method: "openrouter/get", params: {} })),
    );
  });
});

test.describe("when saving fails", () => {
  const error = "write the key: database is locked";
  test.use({ scene: { workspaces: [], openrouter_key: false, openrouter_error: error } });

  test("retains the masked draft and permits another save or dismissal", async ({ page }) => {
    await page.goto("/");
    await openSettings(page);
    await keyField(page).fill("sk-or-v1-example");
    await saveButton(page).click();
    await expect(settings(page).getByRole("alert")).toHaveText(error);
    await expect(keyField(page)).toHaveValue("sk-or-v1-example");
    await expect(keyField(page)).toHaveAttribute("type", "password");
    await expect(saveButton(page)).toBeEnabled();
    await expect(saved(page)).toHaveCount(0);
    await done(page).click();
    await expect(settings(page)).toHaveCount(0);
  });
});
