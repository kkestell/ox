import { basename } from "node:path";
import type { Locator } from "@playwright/test";
import {
  ask,
  clocked,
  expect,
  menuItem,
  newDraft,
  newSession,
  openMenu,
  prompt,
  send,
  sessionButton,
  sessionItem,
  test,
  waiting,
  workspaceSection,
} from "./ui";

// Real touch input, with the release waiting for the menu's long-press event.
async function longPress(target: Locator, menu: Locator) {
  const box = (await target.boundingBox())!;
  const cdp = await target.page().context().newCDPSession(target.page());
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  await expect(menu).toBeVisible();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.describe("touch context menus", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("releasing a session long press leaves its actions open", async ({ ox: page }) => {
    await newSession(page, "original");
    await page.getByRole("button", { name: "Back", exact: true }).tap();
    const menu = page.getByRole("menu", { name: "Session actions" });
    await longPress(sessionButton(page, "original"), menu);
    await menuItem(menu, "Rename…").tap();
    await expect(page.getByRole("alertdialog", { name: "Rename Session" })).toBeVisible();
  });

  test("releasing a workspace long press leaves its actions open", async ({ ox: page, services }) => {
    await newSession(page, "original");
    await page.getByRole("button", { name: "Back", exact: true }).tap();
    const menu = page.getByRole("menu", { name: "Workspace actions" });
    const group = workspaceSection(page, services.workspace).getByRole("button", {
      name: basename(services.workspace),
    });
    await longPress(group, menu);
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await menuItem(menu, "New Session…").tap();
    await expect(prompt(page)).toBeVisible();
  });

  test("releasing a draft long press leaves its actions open", async ({ ox: page }) => {
    await newDraft(page);
    await prompt(page).fill("discard me");
    await page.getByRole("button", { name: "Back", exact: true }).tap();
    const row = sessionButton(page, "discard me");
    const menu = page.getByRole("menu", { name: "Draft actions" });
    await longPress(row, menu);
    await menuItem(menu, "Discard Draft").tap();
    await expect(row).toHaveCount(0);
  });

  test("releasing Send after a long press does not send the draft", async ({ ox: page }) => {
    await newDraft(page);
    await ask(page, "Bash", '{"command":"ls"}');
    await prompt(page).fill("next prompt");
    const menu = page.getByRole("menu", { name: "Actions" });
    await longPress(send(page), menu);
    await menuItem(menu, "Stop").tap();
    await expect(prompt(page)).toHaveValue("next prompt");
    await expect(waiting(page)).toHaveCount(0);
  });

  test("the native contextmenu and release belong to the same Send long press", async ({ ox: page }) => {
    await newDraft(page);
    await ask(page, "Bash", '{"command":"ls"}');
    await prompt(page).fill("next prompt");
    const button = send(page);
    const box = (await button.boundingBox())!;
    const point = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
    const pointer = { ...point, pointerType: "touch", pointerId: 1, isPrimary: true };
    const menu = page.getByRole("menu", { name: "Actions" });
    // Some touch browsers also emit a native contextmenu and a click after the hold.
    await button.dispatchEvent("pointerdown", pointer);
    await expect(menu).toBeVisible();
    await button.dispatchEvent("contextmenu", { ...point, button: 2 });
    await button.dispatchEvent("pointerup", pointer);
    await button.dispatchEvent("click", { ...point, detail: 1 });
    await expect(menu).toBeInViewport({ ratio: 1 });
    await menuItem(menu, "Stop").tap();
    await expect(prompt(page)).toHaveValue("next prompt");
  });

  for (const end of ["touchMove", "touchCancel"] as const) {
    clocked(`a ${end === "touchMove" ? "moving" : "canceled"} touch does not open the menu`, async ({ ox: page }) => {
      await newSession(page, "original");
      await page.getByRole("button", { name: "Back", exact: true }).tap();
      const row = sessionButton(page, "original");
      const box = (await row.boundingBox())!;
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await cdp.send("Input.dispatchTouchEvent", {
        type: end,
        touchPoints: end === "touchMove" ? [{ x: point.x, y: point.y + 30 }] : [],
      });
      await page.clock.runFor(600);
      await expect(page.getByRole("menu")).toHaveCount(0);
      if (end === "touchMove") await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await cdp.detach();
    });
  }
});

test.describe("a narrow touch screen", () => {
  test.use({ viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });

  test("a context menu at the middle of the screen stays in view", async ({ ox: page }) => {
    await newSession(page, "original");
    await page.getByRole("button", { name: "Back", exact: true }).tap();
    const menu = page.getByRole("menu", { name: "Session actions" });
    await longPress(sessionItem(page, "original"), menu);
    await expect(menu).toBeInViewport({ ratio: 1 });
  });
});

test("the context menu dismisses on the next outside pointer press", async ({ ox: page }) => {
  await newSession(page, "original");
  const menu = await openMenu(sessionButton(page, "original"));
  await prompt(page).click();
  await expect(menu).toBeHidden();
});

test("Send has no context menu when the session has no Stop action", async ({ ox: page }) => {
  await newSession(page, "original");
  await prompt(page).fill("next prompt");
  await send(page).click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Actions" })).toHaveCount(0);
});

test("the keyboard opens the context menu and Escape returns focus", async ({ ox: page }) => {
  await newSession(page, "original");
  const row = sessionButton(page, "original");
  await row.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Session actions" });
  await expect(menuItem(menu, "Pin")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menuItem(menu, "Rename…")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(row).toBeFocused();
});

test("choosing a context menu item with the keyboard returns focus", async ({ ox: page }) => {
  await newSession(page, "original");
  const row = sessionButton(page, "original");
  await row.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Session actions" });
  await expect(menuItem(menu, "Pin")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();
  await row.press("Shift+F10");
  await expect(menuItem(menu, "Unpin")).toBeVisible();
});
