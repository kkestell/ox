import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ask, expect, isRequest, newDraft, newSession, prompt, send, sessionButton, stop, test, waiting } from "./ui";

const denial = { behavior: "deny", message: "User declined to answer" };

test("the browser-safe denial shortcut delivers a permission reply", async ({ ox: page }) => {
  await newDraft(page);
  const card = await ask(page, "Bash", '{"command":"ls"}');
  await card.getByRole("textbox", { name: "Reply" }).fill("Not now.");
  const answer = page.waitForRequest(isRequest("session/approve"));
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(card).toHaveCount(0);
  expect((await answer).postDataJSON().params.response).toEqual({ behavior: "deny", message: "Not now." });
});

test("the Decline shortcut denies an answered question from its Other field", async ({ ox: page }) => {
  await newDraft(page);
  const card = await ask(
    page,
    "AskUserQuestion",
    JSON.stringify({ questions: [{ question: "Color?", options: [{ label: "Red" }] }] }),
  );
  await card.getByRole("textbox", { name: "Other answer" }).fill("Green");
  await expect(card.getByRole("button", { name: "Submit" })).toBeEnabled();
  const answer = page.waitForRequest(isRequest("session/approve"));
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(card).toHaveCount(0);
  expect((await answer).postDataJSON().params.response).toEqual(denial);
});

test("a working session offers Stop from Send's context menu when the draft is nonempty", async ({ ox: page }) => {
  await newDraft(page);
  await ask(page, "Bash", '{"command":"ls"}');
  await expect(stop(page)).toBeVisible();
  await prompt(page).fill("next prompt");
  await send(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Stop" }).click();
  await expect(prompt(page)).toHaveValue("next prompt");
  await expect(waiting(page)).toHaveCount(0);
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("tapping Send keeps focus in the prompt", async ({ ox: page }) => {
    await newSession(page, "hello");
    await prompt(page).fill("next prompt");
    await prompt(page).focus();
    await send(page).tap();
    await expect(prompt(page)).toHaveValue("");
    await expect(prompt(page)).toBeFocused();
  });
});

function skill(directory: string, name: string) {
  const path = join(directory, name);
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} description\n---\nSkill instructions.`,
  );
}

test("the skill menu completes the highlighted command with the keyboard", async ({ ox: page, services }) => {
  skill(services.skills, "review");
  skill(services.skills, "research");
  await newDraft(page);
  await prompt(page).fill("/re");
  const menu = page.getByRole("listbox", { name: "Skills" });
  await expect(menu.getByRole("option")).toHaveCount(2);
  await prompt(page).press("ArrowDown");
  await expect(menu.getByRole("option", { name: /review/ })).toHaveAttribute("aria-selected", "true");
  await prompt(page).press("Enter");
  await expect(prompt(page)).toHaveValue("/ox:review ");
  await expect(menu).toBeHidden();
});

test("a restored slash draft discovers skills without another keystroke", async ({ ox: page, services }) => {
  skill(services.skills, "review");
  await newDraft(page);
  await prompt(page).fill("/rev");
  await expect(page.getByRole("option", { name: /review/ })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("ox.drafts") ?? "[]")[0]?.text))
    .toBe("/rev");
  await page.reload();
  await sessionButton(page, "/rev").click();
  await expect(page.getByRole("option", { name: /review/ })).toBeVisible();
});

test("the skill menu discovers changes after reconnecting", async ({ ox: page, services }) => {
  skill(services.skills, "review");
  await newDraft(page);
  await prompt(page).fill("/");
  await expect(page.getByRole("option", { name: /review/ })).toBeVisible();
  skill(services.skills, "research");
  await services.restartRelay();
  await expect(page.getByRole("option", { name: /research/ })).toBeVisible({ timeout: 10000 });
});
