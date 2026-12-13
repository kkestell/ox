import { createRequire } from "node:module";
import type { Locator, Page } from "@playwright/test";
import type jsQR from "jsqr";
import { expect, test } from "./oxd.ts";

declare global {
  interface Window {
    jsQR: typeof jsQR;
  }
}

const address = "studio.local:8765";
const open = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  return page.getByRole("region", { name: "Pairing" });
};

// Read the image as a scanner would. The address stays the same across a rotation.
async function scan(image: Locator) {
  const png = (await image.screenshot()).toString("base64");
  return image.page().evaluate(async (png) => {
    const bitmap = new Image();
    bitmap.src = `data:image/png;base64,${png}`;
    await bitmap.decode();
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return window.jsQR(data, width, height)?.data;
  }, png);
}

test.describe("with a pairing", () => {
  test.use({ scene: { workspaces: [], remote_pairing: { code: `ox://${address}` } } });
  test("scans the code, cancels without unpairing, then scans its replacement", async ({ page, oxd }) => {
    const { code } = await oxd.rpc("remote/pairing", {});
    const requests: unknown[] = [];
    const read = Promise.withResolvers<void>();
    const rotate = Promise.withResolvers<void>();
    await page.route(
      (url) => url.pathname === "/rpc",
      async (route) => {
        const { method, params } = route.request().postDataJSON();
        if (method === "remote/pairing") await read.promise;
        if (method === "remote/unpair") {
          requests.push(params);
          await rotate.promise;
        }
        await route.continue();
      },
    );
    const pairing = await open(page);
    try {
      await expect(pairing.getByRole("status")).toHaveText("Loading…");
    } finally {
      read.resolve();
    }
    const image = pairing.getByRole("img", { name: `QR code for ${address}` });
    await expect(image).toBeVisible();
    await expect(pairing.getByText(address, { exact: true })).toBeVisible();
    await page.addScriptTag({ path: createRequire(import.meta.url).resolve("jsqr") });
    expect(await scan(image)).toBe(code);
    const unpair = pairing.getByRole("button", { name: "Unpair All Devices…" });
    const confirmation = page.getByRole("alertdialog", { name: "Unpair all devices?" });
    await unpair.click();
    await expect(confirmation).toHaveAccessibleDescription(
      "Every device is disconnected and stays out until it scans the new code.",
    );
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmation).toHaveCount(0);
    expect(requests).toEqual([]);
    expect((await oxd.rpc("remote/pairing", {})).code).toBe(code);
    await unpair.click();
    await confirmation.getByRole("button", { name: "Unpair", exact: true }).click();
    try {
      await expect(pairing.getByRole("status")).toHaveText("Loading…");
      await expect(image).toHaveCount(0);
    } finally {
      rotate.resolve();
    }
    await expect(image).toBeVisible();
    const replacement = (await oxd.rpc("remote/pairing", {})).code;
    expect(replacement).not.toBe(code);
    expect(await scan(image)).toBe(replacement);
    expect(requests).toEqual([{}]);
  });
});

test.describe("without a remote port", () => {
  test.use({ scene: { workspaces: [], remote_pairing: {} } });
  test("reports that pairing is off", async ({ page }) => {
    const pairing = await open(page);
    await expect(pairing.getByText("Pairing is off.")).toBeVisible();
    await expect(pairing.getByRole("img")).toHaveCount(0);
    await expect(pairing.getByRole("button")).toHaveCount(0);
  });
});

test("shows the relay's refusal inside Pairing", async ({ page }) => {
  const message = "pairing is available only on the Mac running Ox";
  await page.route(
    (url) => url.pathname === "/rpc",
    (route) =>
      route.request().postDataJSON().method === "remote/pairing"
        ? route.fulfill({ status: 403, body: message })
        : route.continue(),
  );
  const pairing = await open(page);
  await expect(pairing.getByRole("alert")).toHaveText(message);
  await expect(pairing.getByRole("img")).toHaveCount(0);
});
