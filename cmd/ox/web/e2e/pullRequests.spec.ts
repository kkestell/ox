import type { Page, Request } from "@playwright/test";
import { clocked, expect, isRequest, sessions, test, viewIcon } from "./ui";

const list = "github/list_pull_requests";

const panel = (page: Page) => sessions(page).getByRole("region", { name: "Pull requests", exact: true });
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

test("the icons switch the left panel's view", async ({ ox: page }) => {
  await expect(viewIcon(page, "Sessions")).toHaveAttribute("aria-pressed", "true");
  await expect(sessions(page).getByRole("region", { name: "Sessions", exact: true })).toBeVisible();
  await viewIcon(page, "Pull requests").click();
  await expect(viewIcon(page, "Pull requests")).toHaveAttribute("aria-pressed", "true");
  await expect(viewIcon(page, "Sessions")).toHaveAttribute("aria-pressed", "false");
  await expect(panel(page)).toBeVisible();
  await expect(sessions(page).getByRole("region", { name: "Sessions", exact: true })).toBeHidden();
});

test("the showing view's icon closes the panel, and the other icon reopens it on its view", async ({ ox: page }) => {
  await viewIcon(page, "Sessions").click();
  await expect(sessions(page)).toBeHidden();
  await expect(viewIcon(page, "Sessions")).toHaveAttribute("aria-pressed", "false");
  await viewIcon(page, "Pull requests").click();
  await expect(panel(page)).toBeVisible();
  await viewIcon(page, "Pull requests").click();
  await expect(sessions(page)).toBeHidden();
  await viewIcon(page, "Pull requests").click();
  await expect(panel(page)).toBeVisible();
});

test("Add workspace shows only on the Sessions view", async ({ ox: page }) => {
  await expect(addWorkspace(page)).toBeVisible();
  await viewIcon(page, "Pull requests").click();
  await expect(addWorkspace(page)).toHaveCount(0);
  await viewIcon(page, "Sessions").click();
  await expect(addWorkspace(page)).toBeVisible();
});

test.describe("with pull requests in several groups", () => {
  test.use({
    github: {
      accounts: {
        me: {
          body: search(
            [
              pr(1, "Ready one", 30, { mergeStateStatus: "CLEAN" }),
              pr(2, "Conflicted one", 40, { mergeStateStatus: "DIRTY" }),
            ],
            [pr(3, "Theirs", 20, { author: { login: "alice" } })],
          ),
        },
      },
    },
  });

  test("pull requests show in their groups with their reason or author", async ({ ox: page }) => {
    await viewIcon(page, "Pull requests").click();
    await expect(panel(page).getByRole("heading")).toHaveText(["Needs your attention", "Review requested"]);
    await expect(group(page, "Needs your attention").getByRole("listitem")).toHaveText([
      /Conflicted one\s*o\/r #2 · Merge conflicts/,
      /Ready one\s*o\/r #1 · Ready to merge/,
    ]);
    await expect(group(page, "Review requested").getByRole("listitem")).toHaveText([/Theirs\s*o\/r #3 · alice/]);
    await expect(group(page, "Created by you")).toHaveCount(0);
  });
});

test.describe("with a draft", () => {
  test.use({ github: { accounts: { me: { body: search([pr(4, "Sketch", 0, { isDraft: true })]) } } } });

  test("a draft says so under Created by you", async ({ ox: page }) => {
    await viewIcon(page, "Pull requests").click();
    await expect(group(page, "Created by you").getByRole("listitem")).toHaveText([/Sketch\s*o\/r #4 · Draft/]);
  });
});

test.describe("with one pull request", () => {
  test.use({ github: { accounts: { me: { body: search([pr(7, "Linked", 0)]) } } } });

  test("a pull request's title opens it on GitHub in a new tab", async ({ ox: page }) => {
    await viewIcon(page, "Pull requests").click();
    const link = panel(page).getByRole("link", { name: "Linked" });
    await expect(link).toHaveAttribute("href", "https://github.com/o/r/pull/7");
    await expect(link).toHaveAttribute("target", "_blank");
  });
});

test.describe("with an account GitHub refuses", () => {
  test.use({
    github: {
      accounts: {
        refused: { body: { message: "Bad credentials" }, status: 401 },
        good: { body: search([pr(5, "Good one", 0)]) },
      },
    },
  });

  test("an account that cannot be read says why beside another account's pull requests", async ({ ox: page }) => {
    await viewIcon(page, "Pull requests").click();
    await expect(panel(page).getByRole("alert")).toHaveText(
      "Could not read pull requests for refused: github refused the account's token",
    );
    await expect(panel(page).getByRole("link", { name: "Good one" })).toBeVisible();
  });
});

test("with no account signed in, the tab says how to sign in", async ({ ox: page }) => {
  await viewIcon(page, "Pull requests").click();
  await expect(panel(page)).toHaveText("Sign in to GitHub with gh auth login to see pull requests.");
});

test.describe("with gh auth status failing", () => {
  test.use({ github: { failStatus: "keyring locked" } });

  test("a failed request shows its message", async ({ ox: page }) => {
    await viewIcon(page, "Pull requests").click();
    await expect(panel(page).getByRole("alert")).toHaveText("gh auth status: keyring locked");
  });
});

test.describe("with no open pull requests", () => {
  test.use({ github: { accounts: { me: { body: search([]) } } } });

  test("accounts with no open pull requests say so", async ({ ox: page }) => {
    await viewIcon(page, "Pull requests").click();
    await expect(panel(page)).toHaveText("No open pull requests.");
  });
});

// requests collects the page's requests for the pull request listing.
function requests(page: Page) {
  const posted: Request[] = [];
  page.on("request", (request) => {
    if (isRequest(list)(request)) posted.push(request);
  });
  return posted;
}

clocked("the list is not asked for while the Sessions view shows", async ({ ox: page }) => {
  const posted = requests(page);
  await page.clock.runFor(20_000);
  const opened = page.waitForRequest(isRequest(list));
  await viewIcon(page, "Pull requests").click();
  expect(posted[0]).toBe(await opened);
});

clocked("the open view asks again on the next tick", async ({ ox: page }) => {
  const opened = page.waitForRequest(isRequest(list));
  await viewIcon(page, "Pull requests").click();
  await opened;
  await expect(panel(page)).toHaveText("Sign in to GitHub with gh auth login to see pull requests.");
  const next = page.waitForRequest(isRequest(list));
  await page.clock.runFor(1000);
  await next;
});

clocked("the list is not asked for while the panel is closed", async ({ ox: page }) => {
  const opened = page.waitForRequest(isRequest(list));
  await viewIcon(page, "Pull requests").click();
  await opened;
  await expect(panel(page)).toHaveText("Sign in to GitHub with gh auth login to see pull requests.");
  await viewIcon(page, "Pull requests").click();
  await expect(sessions(page)).toBeHidden();
  const posted = requests(page);
  await page.clock.runFor(20_000);
  const reopened = page.waitForRequest(isRequest(list));
  await viewIcon(page, "Pull requests").click();
  expect(posted[0]).toBe(await reopened);
});
