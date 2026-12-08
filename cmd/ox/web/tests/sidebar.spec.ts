import type { Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

const nav = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const section = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

const old = { id: "Zz1Old00aaa", label: "Old idle", state: "parked", ago: 60 };
const archived = { id: "Zz4Arc00aaa", label: "Archived one", state: "parked", archived: true, ago: 30 };
test.describe("workspace groups", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "zinc",
          ago: 100,
          sessions: [
            old,
            { id: "Zz2Pin00aaa", label: "Pinned parked", state: "parked", pinned: true, ago: 50 },
            { id: "Zz3Run00aaa", label: "Running", state: "running", ago: 40 },
            archived,
            {
              id: "Zz5Par00aaa",
              label: "Parked parent",
              state: "parked",
              ago: 20,
              children: [{ id: "Zz6Kid00aaa", label: "Busy child", state: "running", ago: 10 }],
            },
          ],
        },
        { name: "amber", ago: 90, sessions: [{ id: "Am1Nap00aaa", label: "Napping", state: "parked", ago: 30 }] },
        { name: "empty", ago: 90 },
      ],
    },
  });

  test("filters and orders the groups and their top-level sessions", async ({ page }) => {
    await page.goto("/");
    const headings = nav(page).getByRole("heading");
    const rows = page.getByRole("region", { name: "zinc" }).getByRole("listitem");
    await expect(section(page, "Workspaces")).toBeChecked();
    await expect(headings).toHaveText(["amber", "empty", "zinc"]);
    await expect(button(page, "empty")).toHaveCount(0);
    await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Running", "Old idle"]);
    await section(page, "Active").check();
    await expect(headings).toHaveText(["zinc"]);
    await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Running"]);
    await section(page, "Archived").check();
    await expect(headings).toHaveText(["zinc"]);
    await expect(rows).toHaveText(["Archived one"]);
  });

  test("collapses anywhere on the heading, separately for archived sessions", async ({ page }) => {
    await page.goto("/");
    const group = button(page, "zinc");
    const rows = page.getByRole("region", { name: "zinc" }).getByRole("listitem");
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(rows).toHaveCount(0);
    await section(page, "Active").check();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await group.click();
    await section(page, "Workspaces").check();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await section(page, "Archived").check();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await group.click();
    await section(page, "Workspaces").check();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await section(page, "Archived").check();
    await expect(group).toHaveAttribute("aria-expanded", "false");
  });

  test("selects the row's session and opens its detail", async ({ page }) => {
    await page.goto("/");
    const row = button(page, "Running");
    const loaded = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/rpc" &&
        request.postDataJSON()?.method === "session/get",
    );
    await row.click();
    expect((await loaded).postDataJSON().params).toEqual({ session_id: "Zz3Run00aaa" });
    await expect(page).toHaveURL(/#Zz3Run00aaa$/);
    await expect(page.getByRole("heading", { name: "Running" })).toBeVisible();
    if (test.info().project.name === "desktop") await expect(row).toHaveAttribute("aria-current", "page");
    else await expect(button(page, "Back")).toBeVisible();
  });
});

test.describe("with no active sessions", () => {
  test.use({ scene: { workspaces: [{ name: "quiet", ago: 90, sessions: [old, archived] }] } });
  test("labels the empty Active section", async ({ page }) => {
    await page.goto("/");
    await section(page, "Active").check();
    await expect(nav(page).getByText("No Active Sessions", { exact: true })).toBeVisible();
    await expect(nav(page).getByRole("heading")).toHaveCount(0);
  });
});

test.describe("with no workspaces", () => {
  test.use({ scene: { workspaces: [] } });
  test("labels the empty Workspaces and Archived sections", async ({ page }) => {
    await page.goto("/");
    await expect(nav(page).getByText("No Workspaces", { exact: true })).toBeVisible();
    await expect(nav(page).getByRole("heading")).toHaveCount(0);
    await section(page, "Archived").check();
    await expect(nav(page).getByText("No Archived Sessions", { exact: true })).toBeVisible();
    await expect(nav(page).getByRole("heading")).toHaveCount(0);
  });
});

test.describe("families", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "aurora",
          ago: 400,
          sessions: [
            {
              id: "Au1Roo00aaa",
              label: "Root",
              state: "running",
              ago: 120,
              children: [
                {
                  id: "Au2Por00aaa",
                  label: "Port services",
                  state: "parked",
                  ago: 110,
                  children: [{ id: "Au3Baz00aaa", label: "Bazel rules", state: "running", ago: 100 }],
                },
                { id: "Au4Cac00aaa", label: "Cache builds", state: "parked", archived: true, ago: 105 },
              ],
            },
            {
              id: "Au5She00aaa",
              label: "Shelved",
              state: "parked",
              archived: true,
              ago: 200,
              children: [{ id: "Au6Kid00aaa", label: "Shelved kid", state: "parked", archived: true, ago: 190 }],
            },
          ],
        },
        {
          name: "basalt",
          ago: 400,
          sessions: [
            {
              id: "Ba1Gat00aaa",
              label: "Gateway",
              state: "idle",
              ago: 300,
              children: [
                {
                  id: "Ba2Sti00aaa",
                  label: "Stitching",
                  state: "idle",
                  ago: 290,
                  children: [
                    { id: "Ba3App00aaa", label: "Approve", state: "requires_action", ago: 285 },
                    { id: "Ba4Res00aaa", label: "Resolvers", state: "idle", ago: 280 },
                  ],
                },
                { id: "Ba5Rat00aaa", label: "Rate limit", state: "parked", ago: 270 },
              ],
            },
            { id: "Ba6Sol00aaa", label: "Solo", state: "idle", ago: 60 },
          ],
        },
      ],
    },
  });

  const rows = (page: Page, workspace: string) => page.getByRole("region", { name: workspace }).getByRole("listitem");
  const family = (page: Page, title: string) =>
    page
      .getByRole("listitem")
      .filter({ has: button(page, title) })
      .getByRole("button", { name: /^(Show|Hide) Child Sessions$/ });

  test("opens a family from its chevron without selecting it", async ({ page }) => {
    await page.goto("/");
    const aurora = rows(page, "aurora");
    const basalt = rows(page, "basalt");
    await expect(aurora).toHaveText(["Root"]);
    await expect(basalt).toHaveText(["Solo", "Gateway", "Stitching", "Approve"]);
    const root = family(page, "Root");
    await expect(root).toHaveAccessibleName("Show Child Sessions");
    await expect(root).toHaveAttribute("aria-expanded", "false");
    await root.click();
    await expect(aurora).toHaveText(["Root", "Port services", "Cache builds"]);
    await expect(root).toHaveAccessibleName("Hide Child Sessions");
    await expect(root).toHaveAttribute("aria-expanded", "true");
    await expect(page).not.toHaveURL(/#/);
    await expect(button(page, "Root")).not.toHaveAttribute("aria-current");
    await expect(nav(page)).toBeVisible();
    await family(page, "Port services").click();
    await expect(aurora).toHaveText(["Root", "Port services", "Bazel rules", "Cache builds"]);
    await root.click();
    await expect(aurora).toHaveText(["Root"]);
    await root.click();
    await expect(aurora).toHaveText(["Root", "Port services", "Bazel rules", "Cache builds"]);
    await expect(family(page, "Port services")).toHaveAttribute("aria-expanded", "true");
    await family(page, "Gateway").click();
    await expect(basalt).toHaveText(["Solo", "Gateway", "Stitching", "Approve", "Rate limit"]);
    await family(page, "Stitching").click();
    await expect(basalt).toHaveText(["Solo", "Gateway", "Stitching", "Approve", "Resolvers", "Rate limit"]);
    await page.reload();
    await expect(aurora).toHaveText(["Root"]);
    await expect(basalt).toHaveText(["Solo", "Gateway", "Stitching", "Approve"]);
  });

  test("Active keeps the rows leading to a live descendant", async ({ page }) => {
    await page.goto("/");
    await section(page, "Active").check();
    const aurora = rows(page, "aurora");
    const basalt = rows(page, "basalt");
    await expect(aurora).toHaveText(["Root"]);
    await family(page, "Root").click();
    await expect(aurora).toHaveText(["Root", "Port services"]);
    await family(page, "Port services").click();
    await expect(aurora).toHaveText(["Root", "Port services", "Bazel rules"]);
    const gateway = family(page, "Gateway");
    await gateway.click();
    await expect(gateway).toHaveAccessibleName("Hide Child Sessions");
    await expect(basalt).toHaveText(["Solo", "Gateway", "Stitching", "Approve"]);
    await section(page, "Workspaces").check();
    await expect(basalt).toHaveText(["Solo", "Gateway", "Stitching", "Approve", "Rate limit"]);
  });

  test("Archived lists archived families with their children", async ({ page }) => {
    await page.goto("/");
    await section(page, "Archived").check();
    await expect(nav(page).getByRole("heading")).toHaveText(["aurora"]);
    const aurora = rows(page, "aurora");
    await expect(aurora).toHaveText(["Shelved"]);
    await family(page, "Shelved").click();
    await expect(aurora).toHaveText(["Shelved", "Shelved kid"]);
  });
});
