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
  permissionMode,
  prompt,
  send,
  sessionButton,
  sessionItem,
  sessions,
  test,
  thumbnail,
} from "./ui";

const draftRow = (page: Page, title: string) => sessionItem(page, title);

test("a draft lists first in its workspace, named by its prompt, or Untitled while empty", async ({ ox: page }) => {
  await newSession(page, "older");
  await newDraft(page);
  await expect(sessions(page).getByRole("listitem").first()).toContainText("Untitled");
  await prompt(page).fill("a half-typed\nprompt");
  await expect(sessions(page).getByRole("listitem").first()).toContainText("a half-typed prompt");
  await expect(sessions(page).getByRole("img", { name: "draft" })).toHaveCount(1);
  await expect(sessions(page).getByRole("listitem")).toHaveCount(2);
});

test("a draft's dashed circle is as wide as a session's status dot", async ({ ox: page }) => {
  await newSession(page, "older");
  await newDraft(page);
  const width = (selector: string) =>
    sessions(page)
      .locator(selector)
      .first()
      .evaluate((el) => Number.parseFloat(getComputedStyle(el, "::before").width));
  // The circle spans 20 of the icon's 24 units.
  expect(((await width(".circle-dashed")) * 20) / 24).toBeCloseTo(await width(".status"), 1);
});

test("leaving an empty draft removes its row; leaving one with text keeps it", async ({ ox: page }) => {
  await newSession(page, "older");
  await newDraft(page);
  await expect(draftRow(page, "Untitled")).toHaveCount(1);
  await sessionButton(page, "older").click();
  await expect(draftRow(page, "Untitled")).toHaveCount(0);
  await newSessionButton(page).click();
  await prompt(page).fill("keep me");
  await sessionButton(page, "older").click();
  await expect(draftRow(page, "keep me")).toHaveCount(1);
  await sessionButton(page, "keep me").click();
  await expect(prompt(page)).toHaveValue("keep me");
});

test("Discard draft removes the draft, and leaves the blank page when it is open", async ({ ox: page }) => {
  await newSession(page, "older");
  await newDraft(page);
  await prompt(page).fill("discard me");
  await menuItem(await openMenu(draftRow(page, "discard me")), "Discard draft").click();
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
  await menuItem(await openMenu(draftRow(page, "elsewhere")), "Discard draft").click();
  await expect(draftRow(page, "elsewhere")).toHaveCount(0);
  await expect(sessionButton(page, "older")).toHaveAttribute("aria-current", "page");
});

test("Discard draft waits while the draft is being created", async ({ ox: page }) => {
  const create = await hold(page, "session/create");
  await newDraft(page);
  await prompt(page).fill("in flight");
  await send(page).click();
  await create.arrived;
  await sessionItem(page, "Untitled").getByRole("button", { name: "Draft actions" }).click();
  await expect(menuItem(page.getByRole("menu"), "Discard draft")).toBeDisabled();
  await expect(menuItem(page.getByRole("menu"), "Discard draft")).toHaveAccessibleDescription("Wait until Ox answers");
  create.release();
});

test("a draft's text and settings survive a reload; images do not", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  await newDraft(page);
  await prompt(page).fill("through a reload");
  await permissionMode(page).selectOption("auto");
  await location(page).selectOption("worktree");
  await attachPixel(page);
  await page.reload();
  await expect(draftRow(page, "through a reload")).toHaveCount(1);
  await sessionButton(page, "through a reload").click();
  await expect(prompt(page)).toHaveValue("through a reload");
  await expect(permissionMode(page)).toHaveValue("auto");
  await expect(location(page)).toHaveValue("worktree");
  await expect(thumbnail(page)).toHaveCount(0);
});

test("a draft with no text does not survive a reload", async ({ ox: page }) => {
  await newDraft(page);
  await attachPixel(page);
  await page.reload();
  await expect(sessions(page).getByRole("img", { name: "draft" })).toHaveCount(0);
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
    await page.getByRole("option", { name: "Other" }).click();
    await expect(model(page)).toContainText("Other");
    await edit(page, (drafts) => drafts.map((d) => ({ ...d, choice: { ...(d.choice as object), model: "gone" } })));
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
    await edit(page, (drafts) => [...drafts, { workspace_id: "nowhere", text: "lost", worktree: true }]);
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
