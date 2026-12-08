import { mkdtempSync } from "node:fs";
import { basename, join } from "node:path";
import type { Page } from "@playwright/test";
import type { NewSessionForm } from "../src/newSession";
import { fakeConfig } from "./services";
import {
  attachPixel,
  expect,
  gitRepo,
  hold,
  location,
  menuItem,
  model,
  newDraft,
  newSession,
  newSessionButton,
  openMenu,
  openModelPicker,
  openSetting,
  pixel,
  prompt,
  replies,
  rpcCalls,
  send,
  sessionButton,
  sessionItem,
  sessions,
  test,
  thumbnail,
} from "./ui";

const draftRow = (page: Page, title: string) => sessionItem(page, title);

// Wait for the asynchronous browser-storage commit before reloading. The
// restoration tests also use this boundary to supply stale settings.
type Entry = { id: string; form: NewSessionForm; text: string };
const stored = (page: Page, replacement?: Entry[]) =>
  page.evaluate(async (replacement) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("ox-new-session-drafts");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      const tx = db.transaction(["drafts", "images"], replacement ? "readwrite" : "readonly");
      const list = tx.objectStore("drafts");
      if (replacement) list.put(replacement, "list");
      const entries = list.get("list");
      const images = tx.objectStore("images").getAll();
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      return {
        entries: (entries.result ?? []) as Entry[],
        images: images.result as { id: string; images: Uint8Array[] }[],
      };
    } finally {
      db.close();
    }
  }, replacement);

test("a draft lists first in its workspace, named by its first nonblank line", async ({ ox: page }) => {
  await newSession(page, "older");
  await newDraft(page);
  await expect(sessions(page).getByRole("listitem")).toHaveCount(1);
  await prompt(page).fill("a half-typed\nprompt");
  await expect(sessions(page).getByRole("listitem").first().getByRole("button")).toHaveAccessibleName("a half-typed");
  await expect(sessionButton(page, "a half-typed")).toHaveAccessibleDescription("Draft");
  await expect(sessions(page).getByRole("listitem")).toHaveCount(2);
});

test("two drafts in the same workspace retain independent text", async ({ ox: page }) => {
  await newDraft(page);
  await prompt(page).fill("first draft");
  await newDraft(page);
  await prompt(page).fill("second draft");
  await expect(sessions(page).getByRole("listitem").getByRole("button")).toHaveText(["second draft", "first draft"]);
  await sessionButton(page, "first draft").click();
  await expect(prompt(page)).toHaveValue("first draft");
  await sessionButton(page, "second draft").click();
  await expect(prompt(page)).toHaveValue("second draft");
});

test("an empty draft is not listed; leaving one with text keeps it", async ({ ox: page }) => {
  await newSession(page, "older");
  await newDraft(page);
  await expect(draftRow(page, "New Session")).toHaveCount(0);
  await sessionButton(page, "older").click();
  await expect(draftRow(page, "New Session")).toHaveCount(0);
  await newSessionButton(page).click();
  await prompt(page).fill("keep me");
  await sessionButton(page, "older").click();
  await expect(draftRow(page, "keep me")).toHaveCount(1);
  await sessionButton(page, "keep me").click();
  await expect(prompt(page)).toHaveValue("keep me");
});

test("adding a workspace from a draft selects it for creation", async ({ ox: page, services }) => {
  const directory = mkdtempSync(join(services.workspace, "another-"));
  await newDraft(page);
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add Workspace…" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Add Workspace" });
  await dialog.getByRole("textbox", { name: "Absolute path on Mac" }).fill(directory);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: "Workspace", exact: true })).toContainText(basename(directory));
  const creates = rpcCalls(page, "session/create");
  await prompt(page).fill("new workspace");
  await send(page).click();
  await expect(replies(page)).toHaveText("You said: new workspace");
  const listing = await services.request<{ workspaces: { workspace_id: string; path: string }[] }>(
    "workspace/list",
    {},
  );
  expect(creates[0].workspace_id).toBe(
    listing.workspaces.find((w) => basename(w.path) === basename(directory))?.workspace_id,
  );
});

test("Discard draft removes the draft, and leaves the blank page when it is open", async ({ ox: page }) => {
  await newSession(page, "older");
  await newDraft(page);
  await prompt(page).fill("discard me");
  await menuItem(await openMenu(draftRow(page, "discard me")), "Discard Draft").click();
  await expect(draftRow(page, "discard me")).toHaveCount(0);
  await expect(prompt(page)).toHaveCount(0);
  await newSessionButton(page).click();
  await expect(prompt(page)).toHaveValue("");
});

test("Discard draft removes a draft that is not open", async ({ ox: page }) => {
  await newSession(page, "older");
  await newSessionButton(page).click();
  await prompt(page).fill("elsewhere");
  await sessionButton(page, "older").click();
  await menuItem(await openMenu(draftRow(page, "elsewhere")), "Discard Draft").click();
  await expect(draftRow(page, "elsewhere")).toHaveCount(0);
  await expect(sessionButton(page, "older")).toHaveAttribute("aria-current", "page");
});

test("Discard draft waits while the draft is being created", async ({ ox: page }) => {
  const create = await hold(page, "session/create");
  await newDraft(page);
  await prompt(page).fill("in flight");
  await send(page).click();
  await create.arrived;
  await expect(menuItem(await openMenu(draftRow(page, "in flight")), "Discard Draft")).toBeDisabled();
  create.release();
});

test("a draft's text, settings and images survive a reload", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  await newDraft(page, true);
  await prompt(page).fill("initial draft");
  await (await openSetting(page, "Permission Mode")).getByRole("menuitemradio", { name: "Auto" }).click();
  await location(page).click();
  await page.getByRole("menuitemradio", { name: "New Worktree" }).click();
  await attachPixel(page);
  await expect(thumbnail(page)).toBeVisible();
  await expect.poll(async () => (await stored(page)).images[0]?.images.length).toBe(1);
  await prompt(page).fill("through a reload");
  await expect.poll(async () => (await stored(page)).entries[0]?.text).toBe("through a reload");
  await page.reload();
  await expect(draftRow(page, "through a reload")).toHaveCount(1);
  await expect(prompt(page)).toHaveValue("through a reload");
  await expect(location(page)).toContainText("New Worktree");
  await expect(thumbnail(page)).toBeVisible();
  await expect(
    (await openSetting(page, "Permission Mode")).getByRole("menuitemradio", { name: "Auto" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const creates = rpcCalls(page, "session/create");
  await send(page).click();
  await expect(replies(page)).toHaveText("You said: through a reload [images: 1]");
  expect(creates[0].images).toEqual([pixel.toString("base64")]);
});

test("a draft with only an image survives a reload", async ({ ox: page }) => {
  await newDraft(page);
  await attachPixel(page);
  await expect(thumbnail(page)).toBeVisible();
  await expect.poll(async () => (await stored(page)).images[0]?.images.length).toBe(1);
  await page.reload();
  await expect(draftRow(page, "New Session")).toBeVisible();
  await expect(prompt(page)).toHaveValue("");
  await expect(thumbnail(page)).toBeVisible();
});

test("a removed image stays removed after a reload", async ({ ox: page }) => {
  await newDraft(page);
  await prompt(page).fill("keep the text");
  await attachPixel(page);
  await attachPixel(page);
  await expect.poll(async () => (await stored(page)).images[0]?.images.length).toBe(2);
  await page.getByRole("button", { name: "Remove Image 1", exact: true }).click();
  await expect.poll(async () => (await stored(page)).images[0]?.images.length).toBe(1);
  await page.reload();
  await expect(prompt(page)).toHaveValue("keep the text");
  await expect(thumbnail(page, 1)).toBeVisible();
  await expect(thumbnail(page, 2)).toHaveCount(0);
});

test("discarding a saved draft also deletes its images", async ({ ox: page }) => {
  await newDraft(page);
  await prompt(page).fill("discard image");
  await attachPixel(page);
  await expect.poll(async () => (await stored(page)).images.length).toBe(1);
  const discarded = page.url();
  await menuItem(await openMenu(draftRow(page, "discard image")), "Discard Draft").click();
  await expect.poll(() => stored(page)).toEqual({ entries: [], images: [] });
  await page.reload();
  await newDraft(page);
  await prompt(page).fill("new draft");
  await expect.poll(async () => (await stored(page)).entries[0]?.text).toBe("new draft");
  // A stale route cannot select the new draft, even after a reload.
  await page.goto(discarded);
  await expect(draftRow(page, "discard image")).toHaveCount(0);
  await expect(draftRow(page, "new draft")).toBeVisible();
  await expect(prompt(page)).toHaveCount(0);
});

test.describe("restoring drafts", () => {
  test.use({
    config: {
      ...fakeConfig,
      harnesses: {
        fake: {
          models: [
            ...fakeConfig.harnesses.fake.models,
            { id: "other", name: "Other", efforts: [{ id: "low", name: "Low" }] },
          ],
        },
      },
    },
  });

  test("a draft whose model the catalog no longer offers follows the defaults", async ({ ox: page }) => {
    await newDraft(page);
    await prompt(page).fill("stale model");
    await openModelPicker(page);
    await page.getByRole("menuitemradio", { name: "Other" }).click();
    await expect(model(page)).toContainText("Other");
    await expect.poll(async () => (await stored(page)).entries[0]?.form.model).toBe("other");
    const { entries } = await stored(page);
    await stored(
      page,
      entries.map((d) => ({ ...d, form: { ...d.form, model: "gone" } })),
    );
    await page.reload();
    await sessionButton(page, "stale model").click();
    await expect(prompt(page)).toHaveValue("stale model");
    await expect(model(page)).toContainText("Echo");
  });

  test("a stored draft for an unlisted workspace is dropped", async ({ ox: page }) => {
    await newDraft(page);
    await prompt(page).fill("listed");
    await expect.poll(async () => (await stored(page)).entries[0]?.text).toBe("listed");
    const { entries } = await stored(page);
    await stored(page, [
      ...entries,
      { ...entries[0], id: "lost", form: { ...entries[0].form, workspace_id: "nowhere" }, text: "lost" },
    ]);
    await page.reload();
    await expect(draftRow(page, "listed")).toHaveCount(1);
    await expect(draftRow(page, "lost")).toHaveCount(0);
    await expect.poll(async () => (await stored(page)).entries.map((d) => d.text)).toEqual(["listed"]);
  });
});
