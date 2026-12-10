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

// recorded is the live list of params the page sends for method, from now on.
const recorded = (page: Page, method: string) => {
  const params: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.postDataJSON()?.method === method)
      params.push(request.postDataJSON().params);
  });
  return params;
};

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
            { ...archived, unread: 4 },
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

  test("filters and orders the groups and their top-level sessions", async ({ page, oxd }) => {
    await page.goto("/");
    const headings = nav(page).getByRole("heading");
    const rows = titles(page, "zinc");
    await expect(section(page, "Workspaces")).toBeChecked();
    await expect(headings).toHaveText(["amber", "empty", "zinc"]);
    await expect(button(page, "empty")).toHaveCount(0);
    await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Running", "Old idle"]);
    await section(page, "Active").check();
    await expect(headings).toHaveText(["zinc"]);
    await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Busy child", "Running"]);
    await oxd.notify("session/unread", { session_id: "Am1Nap00aaa", unread: 4 });
    await expect(headings).toHaveText(["amber", "zinc"]);
    await expect(titles(page, "amber")).toHaveText(["Napping"]);
    await oxd.notify("session/read", { session_id: "Am1Nap00aaa" });
    await expect(headings).toHaveText(["zinc"]);
    await section(page, "Archived").check();
    await expect(headings).toHaveText(["zinc"]);
    await expect(rows).toHaveText(["Archived one"]);
  });

  test("Active keeps the viewed session after it is read, until another is selected", async ({ page, oxd }) => {
    await page.goto("/");
    await section(page, "Active").check();
    await oxd.notify("session/unread", { session_id: old.id, unread: 4 });
    await button(page, "Old idle").click();
    await expect(page.getByRole("heading", { name: "Old idle", exact: true })).toBeVisible();
    await oxd.notify("session/read", { session_id: old.id });
    if (test.info().project.name !== "desktop") await button(page, "Back").click();
    const rows = titles(page, "zinc");
    if (test.info().project.name === "desktop") {
      await expect(button(page, "Old idle")).not.toHaveAccessibleDescription("Unread");
      await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Busy child", "Running", "Old idle"]);
      await button(page, "Running").click();
      await expect(page).toHaveURL(/#Zz3Run00aaa$/);
    }
    await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Busy child", "Running"]);
  });

  test("collapses anywhere on the heading, separately for archived sessions", async ({ page, oxd }) => {
    await page.goto("/");
    const group = button(page, "zinc");
    const rows = titles(page, "zinc");
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(rows).toHaveCount(0);
    await section(page, "Active").check();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(rows).toHaveText(["Parked parent", "Busy child", "Running"]);
    await oxd.notify("session/unread", { session_id: old.id, unread: 4 });
    await expect(rows).toHaveText(["Parked parent", "Busy child", "Running", "Old idle"]);
    await oxd.notify("session/read", { session_id: old.id });
    await expect(rows).toHaveText(["Parked parent", "Busy child", "Running"]);
    await group.click();
    await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Busy child", "Running"]);
    await section(page, "Workspaces").check();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await expect(rows).toHaveText(["Pinned parked", "Parked parent", "Running", "Old idle"]);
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
    await expect(button(page, "New Session")).toBeDisabled();
    await expect(nav(page).getByRole("heading")).toHaveCount(0);
    await section(page, "Archived").check();
    await expect(nav(page).getByText("No Archived Sessions", { exact: true })).toBeVisible();
    await expect(nav(page).getByRole("heading")).toHaveCount(0);
  });

  test("Add Workspace adds the folder at an absolute path", async ({ page, oxd }) => {
    await page.goto("/");
    await section(page, "Active").check();
    await expect(nav(page).getByText("No Active Sessions", { exact: true })).toBeVisible();
    const creates = recorded(page, "workspace/create");
    const addWorkspace = button(page, "Add Workspace");
    const dialog = page.getByRole("dialog", { name: "Add Workspace" });
    const field = dialog.getByRole("textbox", { name: "Absolute path on Mac" });
    const add = dialog.getByRole("button", { name: "Add", exact: true });
    await addWorkspace.click();
    await expect(dialog).toHaveAccessibleDescription("Enter the folder’s path on the Mac running Ox.");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await expect(add).toBeDisabled();
    for (const path of ["~/Developer/harbor", "Developer/harbor"]) {
      await field.fill(path);
      await expect(add).toBeDisabled();
      await field.press("Enter");
      await expect(dialog).toBeVisible();
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(creates).toEqual([]);

    const path = "/Users/sam/Developer/harbor";
    await addWorkspace.click();
    await expect(field).toHaveValue("");
    await field.fill(path);
    await expect(add).toBeEnabled();
    await field.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(section(page, "Workspaces")).toBeChecked();
    await expect(nav(page).getByRole("heading")).toHaveText(["harbor"]);
    expect(creates).toEqual([{ path }]);

    // Adding an already registered folder switches sections without duplicating it.
    await section(page, "Archived").check();
    await addWorkspace.click();
    await field.fill(path);
    await add.click();
    await expect(dialog).toHaveCount(0);
    await expect(section(page, "Workspaces")).toBeChecked();
    await expect(nav(page).getByRole("heading")).toHaveText(["harbor"]);
    expect(creates).toEqual([{ path }, { path }]);

    await oxd.stop();
    const sidebar =
      test.info().project.name === "desktop" ? page.getByRole("complementary", { name: "Sidebar" }) : page;
    await expect(sidebar.getByRole("status")).toHaveText("Reconnecting to oxd…");
    await sidebar.getByRole("button", { name: "Add Workspace", exact: true }).click();
    await field.fill("/Users/sam/Developer/cove");
    await add.click();
    const failed = page.getByRole("alertdialog", { name: "Can’t Add Workspace" });
    const ok = failed.getByRole("button", { name: "OK" });
    await expect(ok).toBeFocused();
    await ok.click();
    await expect(failed).toHaveCount(0);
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

  test("Active keeps the rows leading to a running or unread descendant", async ({ page, oxd }) => {
    await page.goto("/");
    await section(page, "Active").check();
    const aurora = titles(page, "aurora");
    const basalt = titles(page, "basalt");
    const root = family(page, "Root");
    const port = family(page, "Port services");
    const path = ["Root", "Port services", "Bazel rules"];
    await expect(aurora).toHaveText(path);
    await expect(root).toHaveAttribute("aria-expanded", "false");
    await expect(port).toHaveAttribute("aria-expanded", "false");
    await oxd.notify("session/update", { session_id: "Au3Baz00aaa", type: "state", state: "idle" });
    await expect(aurora).toHaveText(["Root"]);
    await oxd.notify("session/update", { session_id: "Au3Baz00aaa", type: "state", state: "running" });
    await expect(aurora).toHaveText(path);
    await root.click();
    await port.click();
    await expect(root).toHaveAttribute("aria-expanded", "true");
    await expect(port).toHaveAttribute("aria-expanded", "true");
    await expect(aurora).toHaveText(path);
    await root.click();
    await expect(root).toHaveAttribute("aria-expanded", "false");
    await expect(aurora).toHaveText(path);
    const gateway = family(page, "Gateway");
    await gateway.click();
    await expect(gateway).toHaveAccessibleName("Hide Child Sessions");
    const waitingPath = ["Solo", "Gateway", "Stitching", "Approve"];
    await expect(basalt).toHaveText(waitingPath);
    await gateway.click();
    await expect(gateway).toHaveAttribute("aria-expanded", "false");
    await oxd.notify("session/unread", { session_id: "Ba5Rat00aaa", unread: 4 });
    await expect(basalt).toHaveText([...waitingPath, "Rate limit"]);
    await oxd.notify("session/read", { session_id: "Ba5Rat00aaa" });
    await expect(basalt).toHaveText(waitingPath);
    await gateway.click();
    await section(page, "Workspaces").check();
    await expect(aurora).toHaveText(["Root"]);
    await expect(basalt).toHaveText([...waitingPath, "Rate limit"]);
    await gateway.click();
    await expect(basalt).toHaveText(waitingPath);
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

const menu = (page: Page, name: string) => page.getByRole("menu", { name, exact: true });
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const show = (page: Page, title: string) => button(page, title).click({ button: "right" });

test.describe("session menus", () => {
  test.use({ scene: families });

  test("right-click and long press open the same menu", async ({ page }) => {
    await page.goto("/");
    const solo = menu(page, "Solo");
    const topItems = ["Pin", "Rename…", "Archive", "Delete…"];
    await show(page, "Solo");
    await expect(solo.getByRole("menuitem")).toHaveText(topItems);
    await expect(item(page, "Rename…")).toBeEnabled();
    await expect(item(page, "Pin")).toBeFocused();
    for (const [key, name] of [
      ["ArrowDown", "Rename…"],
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
    await expect(item(page, "Archive")).toBeDisabled();
    await expect(item(page, "Delete…")).toBeEnabled();
    await expect(item(page, "Rename…")).toBeEnabled();
    for (const name of ["Rename…", "Delete…", "Pin"]) {
      await page.keyboard.press("ArrowDown");
      await expect(item(page, name)).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await family(page, "Root").click();
    await show(page, "Port services");
    await expect(menu(page, "Port services").getByRole("menuitem")).toHaveText(["Archive", "Delete…"]);
    await expect(item(page, "Archive")).toBeDisabled();
    await expect(item(page, "Delete…")).toBeEnabled();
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

  test("Pin, Unpin, Resume, Archive, and Unarchive act at once", async ({ page, oxd }) => {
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
    const prompts = recorded(page, "session/send");
    await oxd.notify("session/paused", { session_id: "Ba6Sol00aaa" });
    await act("Resume");
    await show(page, "Solo");
    await expect(item(page, "Resume")).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(prompts).toEqual([]);
    const desktop = test.info().project.name === "desktop";
    if (desktop) {
      await button(page, "Solo").click();
      await expect(page).toHaveURL(/#Ba6Sol00aaa$/);
    }
    await act("Archive");
    await expect(button(page, "Solo")).toHaveCount(0);
    await expect(page).not.toHaveURL(/#/);
    if (desktop) await expect(page.getByText("No Session Selected", { exact: true })).toBeVisible();
    await section(page, "Archived").check();
    await act("Unarchive");
    await expect(button(page, "Solo")).toHaveCount(0);
    await section(page, "Workspaces").check();
    await expect(button(page, "Solo")).toBeVisible();
  });

  test("Delete… confirms before deleting the family", async ({ page }) => {
    await page.goto("/");
    await family(page, "Root").click();
    await family(page, "Port services").click();
    const row = button(page, "Root");
    const desktop = test.info().project.name === "desktop";
    if (desktop) {
      await button(page, "Bazel rules").click();
      await expect(page).toHaveURL(/#Au3Baz00aaa$/);
    }
    const dialog = page.getByRole("alertdialog", { name: "Delete “Root”?" });
    const confirm = async () => {
      await show(page, "Root");
      await item(page, "Delete…").click();
      await expect(dialog).toHaveAccessibleDescription(
        "Any sessions beneath this one will also be deleted. You can’t undo this action.",
      );
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    };
    const destroys = recorded(page, "session/destroy");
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
    expect(destroys).toEqual([{ session_id: "Au1Roo00aaa" }]);
    await expect(button(page, "Port services")).toHaveCount(0);
    await expect(button(page, "Gateway")).toBeVisible();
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

test.describe("menu dialogs", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "cobalt",
          ago: 400,
          sessions: [
            { id: "Co1Tid00aaa", label: "Tidy up", state: "idle", ago: 60 },
            {
              id: "Co2Wip00aaa",
              label: "Work in progress",
              state: "idle",
              worktree: true,
              worktree_work: "worktree has uncommitted changes",
              ago: 50,
            },
          ],
        },
        { name: "empty", ago: 300 },
        { name: "spare", ago: 300 },
        {
          name: "attic",
          ago: 300,
          sessions: [{ id: "At1Old00aaa", label: "Shelved", state: "parked", archived: true, ago: 200 }],
        },
      ],
    },
  });
  const heading = (page: Page, name: string) => nav(page).getByRole("heading", { name, exact: true });

  test("Rename… renames the session", async ({ page, oxd }) => {
    await page.goto("/");
    const renames = recorded(page, "session/rename");
    const dialog = page.getByRole("dialog", { name: "Rename Session" });
    const field = dialog.getByRole("textbox", { name: "Title" });
    const rename = dialog.getByRole("button", { name: "Rename" });
    await show(page, "Tidy up");
    await item(page, "Rename…").click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Tidy up");
    for (const blank of ["", "   "]) {
      await field.fill(blank);
      await expect(rename).toBeDisabled();
      await field.press("Enter");
      await expect(dialog).toBeVisible();
    }
    const long = "0123456789".repeat(5);
    await field.fill("");
    await field.pressSequentially(long.slice(0, 49));
    await expect(field).toHaveValue(long.slice(0, 48));
    await field.fill("Fix the sidebar");
    await field.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(button(page, "Fix the sidebar")).toBeVisible();
    expect(renames).toEqual([{ session_id: "Co1Tid00aaa", title: "Fix the sidebar" }]);

    await show(page, "Fix the sidebar");
    await item(page, "Rename…").click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await show(page, "Fix the sidebar");
    await item(page, "Rename…").click();
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(renames).toHaveLength(1);

    await show(page, "Fix the sidebar");
    await item(page, "Rename…").click();
    await oxd.stop();
    await rename.click();
    const failed = page.getByRole("alertdialog", { name: "Can’t Rename Session" });
    await expect(failed.getByRole("button", { name: "OK" })).toBeFocused();
    await failed.getByRole("button", { name: "OK" }).click();
    await expect(failed).toHaveCount(0);
  });

  test("Archiving a worktree that holds work confirms first", async ({ page }) => {
    await page.goto("/");
    const archives = recorded(page, "session/archive");
    const row = button(page, "Work in progress");
    const dialog = page.getByRole("alertdialog", { name: "Archive “Work in progress” anyway?" });
    const archive = async () => {
      await show(page, "Work in progress");
      await item(page, "Archive").click();
      await expect(dialog).toHaveAccessibleDescription(
        "The worktree has uncommitted changes. Archiving deletes the worktree and this work. You can’t undo this action.",
      );
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    };
    await archive();
    expect(archives).toEqual([{ session_id: "Co2Wip00aaa" }]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeVisible();
    await archive();
    await dialog.getByRole("button", { name: "Archive" }).click();
    await expect(row).toHaveCount(0);
    expect(archives.at(-1)).toEqual({ session_id: "Co2Wip00aaa", discard_changes: true });
    await section(page, "Archived").check();
    await expect(row).toBeVisible();

    // The discarded work is gone, so unarchiving and archiving again needs no confirmation.
    await show(page, "Work in progress");
    await item(page, "Unarchive").click();
    await expect(row).toHaveCount(0);
    await section(page, "Workspaces").check();
    await show(page, "Work in progress");
    await item(page, "Archive").click();
    await expect(row).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    expect(archives).toEqual([
      { session_id: "Co2Wip00aaa" },
      { session_id: "Co2Wip00aaa" },
      { session_id: "Co2Wip00aaa", discard_changes: true },
      { session_id: "Co2Wip00aaa" },
    ]);
  });

  test("the workspace heading's menu removes an empty workspace", async ({ page, oxd }) => {
    await page.goto("/");
    const removes = recorded(page, "workspace/remove");
    const remove = item(page, "Remove Workspace…");
    await heading(page, "empty").click({ button: "right" });
    await expect(menu(page, "empty").getByRole("menuitem")).toHaveText(["New Session", "Remove Workspace…"]);
    await expect(remove).toBeEnabled();
    await page.keyboard.press("Escape");
    for (const name of ["attic", "cobalt"]) {
      await heading(page, name).click({ button: "right" });
      await expect(menu(page, name)).toBeVisible();
      await expect(remove).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(menu(page, name)).toHaveCount(0);
    }
    const cobalt = button(page, "cobalt");
    const touch = { pointerType: "touch", isPrimary: true, clientX: 60, clientY: 60 };
    await cobalt.dispatchEvent("pointerdown", touch);
    await expect(menu(page, "cobalt")).toBeVisible();
    await cobalt.dispatchEvent("pointerup", touch);
    await cobalt.dispatchEvent("click");
    await expect(remove).toBeDisabled();
    await expect(cobalt).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");

    const dialog = page.getByRole("alertdialog", { name: "Remove “empty”?" });
    const confirm = async () => {
      await heading(page, "empty").click({ button: "right" });
      await remove.click();
      await expect(dialog).toHaveAccessibleDescription("The folder stays on disk.");
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    };
    await confirm();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(removes).toEqual([]);
    await confirm();
    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(heading(page, "empty")).toHaveCount(0);
    expect(removes).toEqual([{ workspace_id: "ws-empty" }]);

    await heading(page, "spare").click({ button: "right" });
    await remove.click();
    await oxd.stop();
    await page.getByRole("alertdialog", { name: "Remove “spare”?" }).getByRole("button", { name: "Remove" }).click();
    const failed = page.getByRole("alertdialog", { name: "Can’t Remove Workspace" });
    await expect(failed.getByRole("button", { name: "OK" })).toBeFocused();
    await failed.getByRole("button", { name: "OK" }).click();
    await expect(failed).toHaveCount(0);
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
