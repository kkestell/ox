import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  addWorkspace,
  back,
  entry,
  expect,
  files,
  heading,
  hold,
  newSession,
  newSessionButton,
  prompt,
  replies,
  sessionButton,
  sessions,
  showFiles,
  test,
} from "./ui";

const settings = (page: Page) => page.getByRole("button", { name: "Settings", exact: true });
const reconnecting = (page: Page) => page.getByRole("status").filter({ hasText: "Reconnecting to oxd…" });

for (const { width, colorScheme, color } of [
  { width: 390, colorScheme: "light", color: "#ffffff" },
  { width: 390, colorScheme: "dark", color: "#000000" },
  { width: 1440, colorScheme: "light", color: "#ffffff" },
  { width: 1440, colorScheme: "dark", color: "#1b1b1b" },
] as const) {
  test(`browser theme color at ${width}px in ${colorScheme} mode`, async ({ page, services }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme });
    await page.goto(services.url);
    await expect
      .poll(() =>
        page
          .locator('meta[name="theme-color"]')
          .evaluateAll((tags: HTMLMetaElement[]) =>
            tags.filter((tag) => matchMedia(tag.media).matches).map((tag) => tag.content),
          ),
      )
      .toEqual([color]);
  });
}

test("the empty window offers Add Workspace and no session", async ({ page, services }) => {
  await page.goto(services.url);
  await expect(page.getByText("No Session Selected")).toBeVisible();
  await expect(newSessionButton(page)).toBeDisabled();
  await addWorkspace(page, services.workspace);
  await expect(newSessionButton(page)).toBeEnabled();
});

test("Add Workspace accepts only absolute paths", async ({ page, services }) => {
  await page.goto(services.url);
  await page.getByRole("button", { name: "Add Workspace" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Add Workspace" });
  const add = dialog.getByRole("button", { name: "Add", exact: true });
  await expect(add).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Absolute path on Mac" }).fill("relative/path");
  await expect(add).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Absolute path on Mac" }).fill(services.workspace);
  await expect(add).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("a refused Add Workspace shows a failure alert", async ({ page, services }) => {
  await page.goto(services.url);
  const request = await hold(page, "workspace/create");
  await page.getByRole("button", { name: "Add Workspace" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Add Workspace" });
  await dialog.getByRole("textbox", { name: "Absolute path on Mac" }).fill(services.workspace);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await request.arrived;
  await expect(dialog).toBeHidden();
  request.fail("folder unavailable");
  const failure = page.getByRole("alertdialog", { name: "folder unavailable" });
  await expect(failure).toBeVisible();
  await failure.getByRole("button", { name: "OK" }).click();
  await expect(failure).toBeHidden();
});

test("local desktop Settings shows both sections without tabs", async ({ ox: page }) => {
  await settings(page).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const pairing = dialog.getByRole("region", { name: "iPhone Pairing" });
  const openrouter = dialog.getByRole("region", { name: "OpenRouter" });
  await expect(pairing.getByText("iPhone connections are off.")).toBeVisible();
  await expect(openrouter.getByRole("button", { name: "Remove" })).toBeVisible();
  await expect(dialog.getByRole("tablist")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a desktop connection refused pairing only shows OpenRouter settings", async ({ ox: page }) => {
  await page.route("**/rpc*", (route) => {
    if (route.request().postDataJSON()?.method !== "iphone/pairing") return route.fallback();
    return route.fulfill({ status: 403, body: "iPhone pairing is available only on the Mac running Ox" });
  });
  const denied = page.waitForResponse(
    (response) => response.status() === 403 && response.request().postDataJSON()?.method === "iphone/pairing",
  );
  await settings(page).click();
  await denied;
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByRole("button", { name: "Remove" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "iPhone Pairing" })).toBeHidden();
  await expect(dialog.getByText("iPhone pairing is available only on the Mac running Ox")).toBeHidden();
});

test("a failed local pairing request leaves OpenRouter available", async ({ ox: page }) => {
  const held = await hold(page, "iphone/pairing");
  await settings(page).click();
  await held.arrived;
  held.fail("pairing unavailable");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByRole("region", { name: "iPhone Pairing" }).getByText("pairing unavailable")).toBeVisible();
  await expect(
    dialog.getByRole("region", { name: "OpenRouter" }).getByRole("button", { name: "Remove" }),
  ).toBeVisible();
});

test("OpenRouter removal stays pending across closing Settings and rolls back on refusal", async ({ ox: page }) => {
  await settings(page).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const remove = dialog.getByRole("button", { name: "Remove" });
  const held = await hold(page, "openrouter/clear");
  await remove.click();
  await held.arrived;
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  await settings(page).click();
  await expect(dialog.getByRole("progressbar", { name: "Removing" })).toBeVisible();
  held.fail("key refused");
  await expect(remove).toBeEnabled();
  await expect(page.getByText("key refused")).toBeVisible();
});

test("selecting another session from a file removes the old file stack", async ({ ox: page, services }) => {
  writeFileSync(join(services.workspace, "a.txt"), "file text");
  await newSession(page, "first");
  await newSession(page, "second");
  await sessionButton(page, "first").click();
  await showFiles(page);
  await entry(page, "a.txt").click();
  await expect(heading(page)).toHaveText("a.txt");
  await sessionButton(page, "second").click();
  await expect(heading(page)).toHaveText("second");
  await page.goBack();
  await expect(heading(page)).toHaveText("second");
  await expect(files(page)).toBeHidden();
  await page.goForward();
  await expect(files(page)).toBeVisible();
  await expect(heading(page)).toHaveText("second");
});

test("previous and next select visible sidebar rows", async ({ ox: page }) => {
  await newSession(page, "first");
  await newSession(page, "second");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(heading(page)).toHaveText("first");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(heading(page)).toHaveText("second");
});

test("the keyboard opens a draft and sends its prompt", async ({ ox: page }) => {
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(heading(page)).toHaveText("New Session");
  await prompt(page).fill("keyboard prompt");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await expect(replies(page)).toHaveText("You said: keyboard prompt");
});

test("the desktop Files toggle reflects whether the inspector is open", async ({ ox: page }) => {
  await newSession(page, "first");
  const toggle = page.getByRole("button", { name: "Files", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(files(page)).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(files(page)).toBeHidden();
});

test("the desktop file detail returns to the transcript with Back", async ({ ox: page, services }) => {
  writeFileSync(join(services.workspace, "a.txt"), "file text");
  await newSession(page, "first");
  await showFiles(page);
  await entry(page, "a.txt").click();
  await expect(heading(page)).toHaveText("a.txt");
  await expect(page.getByRole("region", { name: "File" })).toHaveText("file text");
  await back(page).click();
  await expect(replies(page)).toHaveText("You said: first");
  await expect(files(page)).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the narrow sidebar toolbar keeps all its controls available", async ({ ox: page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    const toolbar = page.getByRole("toolbar", { name: "Sessions" });
    const section = toolbar.getByRole("radiogroup", { name: "Section" });
    const settings = toolbar.getByRole("button", { name: "Settings" });
    const create = toolbar.getByRole("button", { name: "New Session" });
    for (const control of [section, settings, create]) await expect(control).toBeInViewport({ ratio: 1 });
    // Overlapping controls leave part of a segment or button untappable.
    await expect
      .poll(async () => {
        const [picker, gear, pencil] = await Promise.all([
          section.boundingBox(),
          settings.boundingBox(),
          create.boundingBox(),
        ]);
        return !!picker && !!gear && !!pencil && picker.x + picker.width <= gear.x && gear.x + gear.width <= pencil.x;
      })
      .toBe(true);
    for (const name of ["Active", "Archived", "Workspaces"]) {
      const radio = section.getByRole("radio", { name });
      await expect(radio).toBeInViewport({ ratio: 1 });
      await radio.tap();
      await expect(radio).toBeChecked();
    }
  });

  test("a long session title starts inside the space between Back and Files", async ({ ox: page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    const title = "Add per-tenant rate limiting to the public API";
    await newSession(page, title);
    const toolbar = page.getByRole("toolbar", { name: "Session" });
    const heading = toolbar.getByRole("heading", { level: 1 });
    const back = toolbar.getByRole("button", { name: "Back" });
    const files = toolbar.getByRole("button", { name: "Files" });
    await expect(heading).toHaveText(title);
    await expect(back).toBeInViewport();
    await expect(files).toBeInViewport();
    // A truncated title must preserve its leading text and never cover either control.
    await expect
      .poll(async () => {
        const [left, right, text] = await Promise.all([
          back.boundingBox(),
          files.boundingBox(),
          heading.evaluate((node) => {
            const range = document.createRange();
            const first = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!;
            range.setStart(first, 0);
            range.setEnd(first, 1);
            const glyph = range.getBoundingClientRect();
            const box = node.getBoundingClientRect();
            return { first: glyph.left, start: box.left, end: box.right };
          }),
        ]);
        return (
          !!left && !!right && left.x + left.width <= text.start && text.first >= text.start && text.end <= right.x
        );
      })
      .toBe(true);
  });

  test("Settings shows only applicable settings and closes with Done", async ({ ox: page }) => {
    await settings(page).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog.getByRole("heading", { name: "OpenRouter" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Remove" })).toBeEnabled();
    await expect(dialog.getByText("••••••••••••")).toBeVisible();
    await expect(dialog.getByRole("tablist")).toBeHidden();
    await expect(dialog.getByRole("region", { name: "iPhone Pairing" })).toBeHidden();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
    await expect(settings(page)).toBeVisible();
  });

  test("OpenRouter key removal updates the phone form immediately", async ({ ox: page }) => {
    await settings(page).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const held = await hold(page, "openrouter/clear");
    await dialog.getByRole("button", { name: "Remove" }).click();
    await held.arrived;
    await expect(dialog.getByRole("progressbar", { name: "Removing" })).toBeVisible();
    await expect(dialog.getByLabel("API Key")).toBeVisible();
    held.release();
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  test("OpenRouter key save updates the phone form immediately", async ({ ox: page, services }) => {
    await services.request("openrouter/clear", {});
    await settings(page).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const save = dialog.getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await dialog.getByLabel("API Key").fill("sk-or-v1-stand-in");
    const held = await hold(page, "openrouter/set");
    await save.click();
    await held.arrived;
    await expect(dialog.getByRole("progressbar", { name: "Saving" })).toBeVisible();
    await expect(dialog.getByText("••••••••••••")).toBeVisible();
    held.release();
    await expect(dialog.getByRole("button", { name: "Remove" })).toBeEnabled();
  });

  test("a refused key save keeps the entered value in the phone form", async ({ ox: page, services }) => {
    await services.request("openrouter/clear", {});
    await settings(page).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const key = dialog.getByLabel("API Key");
    await key.fill("sk-or-v1-stand-in");
    const held = await hold(page, "openrouter/set");
    await dialog.getByRole("button", { name: "Save" }).click();
    await held.arrived;
    held.fail("key refused");
    await expect(dialog.getByRole("alert")).toHaveText("key refused");
    await expect(key).toHaveValue("sk-or-v1-stand-in");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  test("Files and a file push levels onto the browser history", async ({ ox: page, services }) => {
    mkdirSync(join(services.workspace, "src"));
    writeFileSync(join(services.workspace, "src", "a.txt"), "file text");
    await newSession(page, "first");
    await expect(sessions(page)).toBeHidden();
    const sessionURL = page.url();
    await showFiles(page);
    await expect(page).toHaveURL(`${sessionURL}/files`);
    await entry(page, "src").click();
    await entry(page, "a.txt").click();
    await expect(page).toHaveURL(`${sessionURL}/files/src/a.txt`);
    await expect(page.getByRole("region", { name: "File" })).toHaveText("file text");
    await page.goBack();
    await expect(files(page)).toBeVisible();
    await page.goBack();
    await expect(replies(page)).toHaveText("You said: first");
    await page.goForward();
    await expect(files(page)).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("region", { name: "File" })).toHaveText("file text");
  });

  test("reloading a file link restores the file and its Back stack", async ({ ox: page, services }) => {
    writeFileSync(join(services.workspace, "a.txt"), "file text");
    await newSession(page, "first");
    await showFiles(page);
    await entry(page, "a.txt").click();
    await expect(page.getByRole("region", { name: "File" })).toHaveText("file text");
    await page.reload();
    await expect(page.getByRole("region", { name: "File" })).toHaveText("file text");
    await back(page).click();
    await expect(files(page)).toBeVisible();
    await back(page).click();
    await expect(replies(page)).toHaveText("You said: first");
    await back(page).click();
    await expect(sessions(page)).toBeVisible();
  });

  test("a reconnect is visible in the session", async ({ ox: page, services }) => {
    await newSession(page, "first");
    const list = await hold(page, "workspace/list");
    await services.restartRelay();
    await list.arrived;
    await expect(reconnecting(page)).toBeVisible();
    list.release();
    await expect(reconnecting(page)).toBeHidden();
  });
});
