import type { Page, Request } from "@playwright/test";
import { clocked, expect, isRequest, sessions, test } from "./ui";

const list = "github/list_pull_requests";

const tab = (page: Page, name: string) => sessions(page).getByRole("tab", { name, exact: true });
const panel = (page: Page) => sessions(page).getByRole("tabpanel", { name: "Pull requests" });
const group = (page: Page, name: string) => panel(page).getByRole("region", { name, exact: true });
const addWorkspace = (page: Page) => page.getByRole("button", { name: "Add workspace" });

// pr is a pull request as GitHub's GraphQL API returns it, open and blocked
// by default, updated minute minutes past the hour.
function pr(number: number, title: string, minute: number, fields: Record<string, unknown> = {}) {
  return {
    number,
    title,
    url: `https://github.com/o/r/pull/${number}`,
    isDraft: false,
    updatedAt: `2026-11-29T01:${String(minute).padStart(2, "0")}:00Z`,
    repository: { nameWithOwner: "o/r" },
    author: { login: "someone" },
    reviewDecision: null,
    mergeStateStatus: "BLOCKED",
    reviewRequests: { totalCount: 0 },
    statusCheckRollup: null,
    headRefOid: "head",
    latestOpinionatedReviews: { nodes: [] },
    ...fields,
  };
}

const search = (authored: object[], requested: object[] = []) => ({
  data: { authored: { nodes: authored }, requested: { nodes: requested } },
});

test("each tab shows its own panel", async ({ ox: page }) => {
  await expect(tab(page, "Sessions")).toHaveAttribute("aria-selected", "true");
  await expect(sessions(page).getByRole("tabpanel", { name: "Sessions" })).toBeVisible();
  await tab(page, "Pull requests").click();
  await expect(tab(page, "Pull requests")).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).toBeVisible();
  await expect(sessions(page).getByRole("tabpanel", { name: "Sessions" })).toBeHidden();
});

test("Left and Right move between the tabs", async ({ ox: page }) => {
  await tab(page, "Sessions").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Pull requests")).toBeFocused();
  await expect(tab(page, "Pull requests")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Sessions")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Pull requests")).toBeFocused();
  await expect(panel(page)).toBeVisible();
});

test("Add workspace shows only on the Sessions tab", async ({ ox: page }) => {
  await expect(addWorkspace(page)).toBeVisible();
  await tab(page, "Pull requests").click();
  await expect(addWorkspace(page)).toHaveCount(0);
  await tab(page, "Sessions").click();
  await expect(addWorkspace(page)).toBeVisible();
});

test("pull requests show in their groups with their reason or author", async ({ ox: page, services }) => {
  services.github.signIn("me");
  services.github.answer(
    "me",
    search(
      [
        pr(1, "Ready one", 30, { mergeStateStatus: "CLEAN" }),
        pr(2, "Conflicted one", 40, { mergeStateStatus: "DIRTY" }),
      ],
      [pr(3, "Theirs", 20, { author: { login: "alice" } })],
    ),
  );
  await tab(page, "Pull requests").click();
  await expect(panel(page).getByRole("heading")).toHaveText(["Needs your attention", "Review requested"]);
  await expect(group(page, "Needs your attention").getByRole("listitem")).toHaveText([
    /Conflicted one\s*o\/r #2 · Merge conflicts/,
    /Ready one\s*o\/r #1 · Ready to merge/,
  ]);
  await expect(group(page, "Review requested").getByRole("listitem")).toHaveText([/Theirs\s*o\/r #3 · alice/]);
  await expect(group(page, "Created by you")).toHaveCount(0);
});

test("a draft says so under Created by you", async ({ ox: page, services }) => {
  services.github.signIn("me");
  services.github.answer("me", search([pr(4, "Sketch", 0, { isDraft: true })]));
  await tab(page, "Pull requests").click();
  await expect(group(page, "Created by you").getByRole("listitem")).toHaveText([/Sketch\s*o\/r #4 · Draft/]);
});

test("a pull request's title opens it on GitHub in a new tab", async ({ ox: page, services }) => {
  services.github.signIn("me");
  services.github.answer("me", search([pr(7, "Linked", 0)]));
  await tab(page, "Pull requests").click();
  const link = panel(page).getByRole("link", { name: "Linked" });
  await expect(link).toHaveAttribute("href", "https://github.com/o/r/pull/7");
  await expect(link).toHaveAttribute("target", "_blank");
});

test("an account that cannot be read says why beside another account's pull requests", async ({
  ox: page,
  services,
}) => {
  services.github.signIn("refused", "good");
  services.github.answer("refused", { message: "Bad credentials" }, 401);
  services.github.answer("good", search([pr(5, "Good one", 0)]));
  await tab(page, "Pull requests").click();
  await expect(panel(page).getByRole("alert")).toHaveText(
    "Could not read pull requests for refused: github refused the account's token",
  );
  await expect(panel(page).getByRole("link", { name: "Good one" })).toBeVisible();
});

test("with no account signed in, the tab says how to sign in", async ({ ox: page }) => {
  await tab(page, "Pull requests").click();
  await expect(panel(page)).toHaveText("Sign in to GitHub with gh auth login to see pull requests.");
});

test("a failed request shows its message", async ({ ox: page, services }) => {
  services.github.failStatus("keyring locked");
  await tab(page, "Pull requests").click();
  await expect(panel(page).getByRole("alert")).toHaveText("gh auth status: keyring locked");
});

test("accounts with no open pull requests say so", async ({ ox: page, services }) => {
  services.github.signIn("me");
  services.github.answer("me", search([]));
  await tab(page, "Pull requests").click();
  await expect(panel(page)).toHaveText("No open pull requests.");
});

test("the tab choice survives closing and reopening the session list", async ({ ox: page }) => {
  await tab(page, "Pull requests").click();
  const toggle = page.getByRole("button", { name: "Toggle sessions" }).first();
  await toggle.click();
  await expect(sessions(page)).toBeHidden();
  await page.getByRole("button", { name: "Toggle sessions" }).first().click();
  await expect(tab(page, "Pull requests")).toHaveAttribute("aria-selected", "true");
});

// requests collects the page's requests for the pull request listing.
function requests(page: Page) {
  const posted: Request[] = [];
  page.on("request", (request) => {
    if (isRequest(list)(request)) posted.push(request);
  });
  return posted;
}

clocked("the list is not asked for while the Sessions tab shows", async ({ ox: page }) => {
  const posted = requests(page);
  await page.clock.runFor(20_000);
  const opened = page.waitForRequest(isRequest(list));
  await tab(page, "Pull requests").click();
  expect(posted[0]).toBe(await opened);
});

clocked("the open tab asks again after 15 seconds and not before", async ({ ox: page }) => {
  const opened = page.waitForRequest(isRequest(list));
  await tab(page, "Pull requests").click();
  await opened;
  await expect(panel(page)).toHaveText("Sign in to GitHub with gh auth login to see pull requests.");
  const posted = requests(page);
  await page.clock.runFor(14_000);
  const next = page.waitForRequest(isRequest(list));
  await page.clock.runFor(1000);
  expect(posted[0]).toBe(await next);
});

clocked("the list is not asked for while the session list is closed", async ({ ox: page }) => {
  const opened = page.waitForRequest(isRequest(list));
  await tab(page, "Pull requests").click();
  await opened;
  await expect(panel(page)).toHaveText("Sign in to GitHub with gh auth login to see pull requests.");
  await page.getByRole("button", { name: "Toggle sessions" }).first().click();
  await expect(sessions(page)).toBeHidden();
  const posted = requests(page);
  await page.clock.runFor(20_000);
  const reopened = page.waitForRequest(isRequest(list));
  await page.getByRole("button", { name: "Toggle sessions" }).first().click();
  expect(posted[0]).toBe(await reopened);
});
