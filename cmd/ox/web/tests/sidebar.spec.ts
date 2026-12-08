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
