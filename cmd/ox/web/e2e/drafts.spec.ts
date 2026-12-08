import { mkdtempSync } from "node:fs";
import { basename, join } from "node:path";
import type { Page } from "@playwright/test";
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
  await prompt(page).fill("through a reload");
  await (await openSetting(page, "Permission Mode")).getByRole("menuitemradio", { name: "Auto" }).click();
  await location(page).click();
  await page.getByRole("menuitemradio", { name: "New Worktree" }).click();
  await attachPixel(page);
  await expect(thumbnail(page)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("ox.drafts") ?? "[]")[0]?.images.length))
    .toBe(1);
  await page.reload();
  await expect(draftRow(page, "through a reload")).toHaveCount(1);
  await sessionButton(page, "through a reload").click();
  await expect(prompt(page)).toHaveValue("through a reload");
  await expect(location(page)).toContainText("New Worktree");
  await expect(thumbnail(page)).toBeVisible();
  await expect(
    (await openSetting(page, "Permission Mode")).getByRole("menuitemradio", { name: "Auto" }),
  ).toHaveAttribute("aria-checked", "true");
});

test("a draft with only an image survives a reload", async ({ ox: page }) => {
  await newDraft(page);
  await attachPixel(page);
  await expect(thumbnail(page)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("ox.drafts") ?? "[]")[0]?.images.length))
    .toBe(1);
  await page.reload();
  await sessionButton(page, "New Session").click();
  await expect(prompt(page)).toHaveValue("");
  await expect(thumbnail(page)).toBeVisible();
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

  // edit rewrites the stored drafts, as another version of the page could
  // have left them.
  const edit = (page: Page, change: (drafts: Record<string, unknown>[]) => unknown) =>
    page.evaluate(
      ([source]) => {
        const drafts = JSON.parse(localStorage.getItem("ox.drafts") ?? "[]");
        const change = new Function("drafts", `return (${source})(drafts)`);
        localStorage.setItem("ox.drafts", JSON.stringify(change(drafts)));
      },
      [change.toString()],
    );

  test("a draft whose model the catalog no longer offers follows the defaults", async ({ ox: page }) => {
    await newDraft(page);
    await prompt(page).fill("stale model");
    await openModelPicker(page);
    await page.getByRole("menuitemradio", { name: "Other" }).click();
    await expect(model(page)).toContainText("Other");
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("ox.drafts") ?? "[]")[0]?.form.model))
      .toBe("other");
    await edit(page, (drafts) => drafts.map((d) => ({ ...d, form: { ...(d.form as object), model: "gone" } })));
    await page.reload();
    await sessionButton(page, "stale model").click();
    await expect(prompt(page)).toHaveValue("stale model");
    await expect(model(page)).toContainText("Echo");
  });

  test("a stored draft for an unlisted workspace is dropped, and malformed storage is ignored", async ({
    ox: page,
  }) => {
    await newDraft(page);
    await prompt(page).fill("listed");
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("ox.drafts") ?? "[]")[0]?.text))
      .toBe("listed");
    await edit(page, (drafts) => [
      ...drafts,
      { ...drafts[0], id: "lost", form: { ...(drafts[0].form as object), workspace_id: "nowhere" }, text: "lost" },
    ]);
    await page.reload();
    await expect(draftRow(page, "listed")).toHaveCount(1);
    await expect(draftRow(page, "lost")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("ox.drafts"))).not.toContain("nowhere");
    await page.evaluate(() => localStorage.setItem("ox.drafts", "{not json"));
    await page.reload();
    await newSessionButton(page).click();
    await expect(prompt(page)).toHaveValue("");
  });
});
