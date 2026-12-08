import type { Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

const nav = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const section = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
// titles are a workspace group's row titles, top to bottom: the buttons in
// its list other than family chevrons.
const titles = (page: Page, workspace: string) =>
  page
    .getByRole("region", { name: workspace })
    .getByRole("list")
    .getByRole("button", { name: /^(?!(Show|Hide) Child Sessions$)/ });

const sent = async (page: Page, method: string) =>
  (
    await page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/rpc" &&
        request.postDataJSON()?.method === method,
    )
  ).postDataJSON().params;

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
    const rows = titles(page, "zinc");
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
    const rows = titles(page, "zinc");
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
    const loaded = sent(page, "session/get");
    await row.click();
    expect(await loaded).toEqual({ session_id: "Zz3Run00aaa" });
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

const families = {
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
                { id: "Ba4Res00aaa", label: "Resolvers", state: "idle", configuring: true, ago: 280 },
              ],
            },
            { id: "Ba5Rat00aaa", label: "Rate limit", state: "parked", ago: 270 },
          ],
        },
        { id: "Ba6Sol00aaa", label: "Solo", state: "idle", ago: 60 },
      ],
    },
  ],
};

const family = (page: Page, title: string) =>
  page
    .getByRole("listitem")
    .filter({ has: button(page, title) })
    .getByRole("button", { name: /^(Show|Hide) Child Sessions$/ });

test.describe("families", () => {
  test.use({ scene: families });

  test("opens a family from its chevron without selecting it", async ({ page }) => {
    await page.goto("/");
    const aurora = titles(page, "aurora");
    const basalt = titles(page, "basalt");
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
    const aurora = titles(page, "aurora");
    const basalt = titles(page, "basalt");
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
    const aurora = titles(page, "aurora");
    await expect(aurora).toHaveText(["Shelved"]);
    await family(page, "Shelved").click();
    await expect(aurora).toHaveText(["Shelved", "Shelved kid"]);
  });
});

test.describe("session menus", () => {
  test.use({ scene: families });
  const menu = (page: Page, name: string) => page.getByRole("menu", { name, exact: true });
  const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
  const show = (page: Page, title: string) => button(page, title).click({ button: "right" });

  test("right-click and long press open the same menu", async ({ page }) => {
    await page.goto("/");
    const solo = menu(page, "Solo");
    const topItems = ["Pin", "Rename…", "Archive", "Delete…"];
    await show(page, "Solo");
    await expect(solo.getByRole("menuitem")).toHaveText(topItems);
    await expect(item(page, "Rename…")).toBeDisabled();
    await expect(item(page, "Pin")).toBeFocused();
    for (const [key, name] of [
      ["ArrowDown", "Archive"],
      ["End", "Delete…"],
      ["ArrowDown", "Pin"],
      ["ArrowUp", "Delete…"],
      ["Home", "Pin"],
    ]) {
      await page.keyboard.press(key);
      await expect(item(page, name)).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(solo).toHaveCount(0);
    await button(page, "Solo").focus();
    await button(page, "Solo").dispatchEvent("contextmenu", { clientX: 150, clientY: 160 });
    await expect(item(page, "Pin")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(solo).toHaveCount(0);
    await expect(button(page, "Solo")).toBeFocused();
    await show(page, "Root");
    await expect(menu(page, "Root").getByRole("menuitem")).toHaveText(topItems);
    for (const name of ["Rename…", "Archive", "Delete…"]) await expect(item(page, name)).toBeDisabled();
    await page.keyboard.press("Escape");
    await family(page, "Root").click();
    await show(page, "Port services");
    await expect(menu(page, "Port services").getByRole("menuitem")).toHaveText(["Archive", "Delete…"]);
    for (const name of ["Archive", "Delete…"]) await expect(item(page, name)).toBeDisabled();
    await page.keyboard.press("Escape");
    await show(page, "Cache builds");
    await expect(menu(page, "Cache builds").getByRole("menuitem")).toHaveText(["Unarchive", "Delete…"]);
    for (const name of ["Unarchive", "Delete…"]) await expect(item(page, name)).toBeEnabled();
    await section(page, "Archived").check();
    await family(page, "Shelved").click();
    await show(page, "Shelved kid");
    await expect(item(page, "Unarchive")).toBeDisabled();
    await expect(item(page, "Delete…")).toBeEnabled();
    await section(page, "Workspaces").check();
    const row = button(page, "Solo");
    const touch = { pointerType: "touch", isPrimary: true, clientX: 150, clientY: 160 };
    await row.dispatchEvent("pointerdown", touch);
    await expect(solo).toBeVisible();
    await row.dispatchEvent("pointerup", touch);
    await row.dispatchEvent("click");
    await expect(solo.getByRole("menuitem")).toHaveText(topItems);
    await expect(page).not.toHaveURL(/#/);
    await section(page, "Workspaces").click();
    await expect(solo).toHaveCount(0);
  });

  test("Pin, Unpin, Archive, and Unarchive act at once", async ({ page }) => {
    await page.goto("/");
    const act = async (name: string) => {
      await show(page, "Solo");
      const request = sent(page, `session/${name.toLowerCase()}`);
      await item(page, name).click();
      expect(await request).toEqual({ session_id: "Ba6Sol00aaa" });
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
    };
    await act("Pin");
    await act("Unpin");
    await act("Archive");
    await expect(button(page, "Solo")).toHaveCount(0);
    await section(page, "Archived").check();
    await act("Unarchive");
    await expect(button(page, "Solo")).toHaveCount(0);
    await section(page, "Workspaces").check();
    await expect(button(page, "Solo")).toBeVisible();
  });

  test("Delete… confirms before deleting", async ({ page }) => {
    await page.goto("/");
    const row = button(page, "Solo");
    const desktop = test.info().project.name === "desktop";
    if (desktop) {
      await row.click();
      await expect(page).toHaveURL(/#Ba6Sol00aaa$/);
    }
    const dialog = page.getByRole("alertdialog", { name: "Delete “Solo”?" });
    const confirm = async () => {
      await show(page, "Solo");
      await item(page, "Delete…").click();
      await expect(dialog).toHaveAccessibleDescription("You can’t undo this action.");
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    };
    const destroys: unknown[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.postDataJSON()?.method === "session/destroy")
        destroys.push(r.postDataJSON().params);
    });
    await confirm();
    await button(page, "Cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeVisible();
    await confirm();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(destroys).toEqual([]);
    await confirm();
    await button(page, "Delete").click();
    await expect(row).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    expect(destroys).toEqual([{ session_id: "Ba6Sol00aaa" }]);
    await expect(page).not.toHaveURL(/#/);
    if (desktop) await expect(page.getByText("No Session Selected", { exact: true })).toBeVisible();
  });

  test("a failed action shows an alert with OK", async ({ page }) => {
    await page.goto("/");
    await family(page, "Gateway").click();
    await family(page, "Stitching").click();
    await show(page, "Resolvers");
    const request = sent(page, "session/archive");
    await item(page, "Archive").click();
    expect(await request).toEqual({ session_id: "Ba4Res00aaa" });
    const dialog = page.getByRole("alertdialog", { name: "Can’t Archive Session" });
    await expect(dialog).toHaveAccessibleDescription("session is busy");
    await expect(button(page, "OK")).toBeFocused();
    await button(page, "OK").click();
    await expect(dialog).toHaveCount(0);
    await expect(button(page, "Resolvers")).toBeVisible();
  });
});

test.describe("marks", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "basalt",
          ago: 9000,
          sessions: [
            { id: "Mk1Wai00aaa", label: "Approve the migration", state: "requires_action", unread: 4, ago: 50 },
            { id: "Mk2Run00aaa", label: "Running and unread", state: "running", unread: 4, ago: 40 },
            { id: "Mk3Bgu00aaa", label: "Background and unread", state: "background", unread: 4, ago: 30 },
            { id: "Mk4Bga00aaa", label: "Background alone", state: "background", ago: 20 },
            { id: "Mk5Par00aaa", label: "Parked", state: "parked", ago: 400 },
            { id: "Mk6Idl00aaa", label: "Idle", state: "idle", ago: 0 },
            { id: "Mk7She00aaa", label: "Shelved and unread", state: "running", archived: true, unread: 4, ago: 60 },
            { id: "Mk8She00aaa", label: "Shelved waiting", state: "requires_action", archived: true, ago: 3000 },
          ],
        },
      ],
    },
  });

  test("shows one trailing mark per row", async ({ page }) => {
    await page.goto("/");
    const marks = {
      "Approve the migration": "Waiting",
      "Running and unread": "Running",
      "Background and unread": "Unread",
      "Background alone": "Background Work",
      Parked: "6h",
      Idle: "now",
    };
    for (const [title, mark] of Object.entries(marks)) {
      await expect(button(page, title)).toHaveAccessibleDescription(mark);
    }
    await section(page, "Archived").check();
    await expect(button(page, "Shelved and unread")).toHaveAccessibleDescription("Unread");
    await expect(button(page, "Shelved waiting")).toHaveAccessibleDescription("2d");

    await section(page, "Workspaces").check();
    const spinner = page.getByRole("img", { name: "Running", exact: true });
    await expect(spinner).toBeVisible();
    // A click over the mark belongs to the row, not the mark itself.
    await spinner.click({ force: true });
    await expect(page).toHaveURL(/#Mk2Run00aaa$/);
  });

  test("updates ages every minute", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    const idle = button(page, "Idle");
    await expect(idle).toHaveAccessibleDescription("now");
    await page.clock.fastForward("01:00");
    await expect(idle).toHaveAccessibleDescription("1m");
  });
});
