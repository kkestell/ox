import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { claudeScript } from "./claude.ts";
import { disconnect, expect, type Ox, test } from "./oxd.ts";
import { archivedToggle, newSessionIn, showArchived } from "./sidebar.ts";

const nav = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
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

async function markRead(oxd: Ox, session_id: string) {
  const { workspaces } = await oxd.rpc("workspace/list", {});
  const through = workspaces.flatMap((w) => w.sessions).find((s) => s.session_id === session_id)?.unread;
  expect(through).toBeGreaterThan(0);
  await oxd.rpc("session/mark_read", { session_id, through: through! });
}

const old = { id: "Zz1Old00aaa", label: "Old idle", state: "parked", ago: 60 };
const archived = { id: "Zz4Arc00aaa", label: "Archived one", state: "parked", archived: true, ago: 30 };
test.describe("workspace groups", () => {
  const initialOrder = ["Pinned parked", "Agent-started parent", "Busy child", "Old idle", "Reporter", "Running"];
  test.use({
    scene: {
      workspaces: [
        {
          name: "zinc",
          ago: 100,
          sessions: [
            {
              ...old,
              history_ago: 30,
              harness: "pi",
              children: [{ id: "Reporter", label: "Reporter", harness: "claude", state: "parked", ago: 55 }],
            },
            { id: "Zz2Pin00aaa", label: "Pinned parked", state: "parked", pinned: true, ago: 50 },
            { id: "Zz3Run00aaa", label: "Running", harness: "pi", state: "running", ago: 40 },
            { ...archived, unread: 4 },
            {
              id: "Zz5Par00aaa",
              label: "Agent-started parent",
              harness: "pi",
              state: "parked",
              ago: 20,
              children: [{ id: "Zz6Kid00aaa", label: "Busy child", state: "running", ago: 10 }],
            },
          ],
        },
        { name: "amber", ago: 90, sessions: [{ id: "Am1Nap00aaa", label: "Napping", state: "parked", ago: 30 }] },
        { name: "empty", ago: 90 },
      ],
      histories: {
        Zz5Par00aaa: [{ type: "message", from: old.id, from_label: old.label, text: "Start here" }, { type: "done" }],
      },
    },
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring.
    claude: async ({}, use, info) =>
      use(claudeScript(info, 'take()\ntool("report_to_parent", {"text": "Progress report"})')),
  });

  test("filters and orders the groups and their top-level sessions", async ({ page, oxd }) => {
    await page.goto("/");
    const headings = nav(page).getByRole("heading");
    const rows = titles(page, "zinc");
    await expect(archivedToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(headings).toHaveText(["amber", "empty", "zinc"]);
    await expect(button(page, "empty")).toHaveCount(0);
    for (const name of ["amber", "empty", "zinc"]) await expect(newSessionIn(page, name)).toBeEnabled();
    await expect(rows).toHaveText(initialOrder);
    await oxd.rpc("session/send", { session_id: "Reporter", text: "Report progress to the parent." });
    await expect
      .poll(async () =>
        (await oxd.rpc("session/get", { session_id: old.id })).history.some(
          (update) => update.type === "prompt" && update.reports?.some((report) => report.text === "Progress report"),
        ),
      )
      .toBe(true);
    await expect(rows).toHaveText(initialOrder);
    await oxd.rpc("session/send", { session_id: old.id, text: "Continue" });
    const reordered = ["Pinned parked", "Old idle", "Reporter", "Agent-started parent", "Busy child", "Running"];
    await expect(rows).toHaveText(reordered);
    await page.reload();
    await expect(rows).toHaveText(reordered);
    await showArchived(page);
    await expect(headings).toHaveText(["zinc"]);
    await expect(rows).toHaveText(["Archived one"]);
    await expect(newSessionIn(page, "zinc")).toHaveCount(0);
  });

  test("collapses anywhere on the heading, separately for archived sessions", async ({ page }) => {
    await page.goto("/");
    const group = button(page, "zinc");
    const rows = titles(page, "zinc");
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(rows).toHaveCount(0);
    await showArchived(page);
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await group.click();
    await showArchived(page, false);
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await group.click();
    await expect(rows).toHaveText(initialOrder);
    await showArchived(page);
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

test.describe("with no workspaces", () => {
  test.use({ scene: { workspaces: [] } });
  test("labels the empty workspaces and archived views", async ({ page }) => {
    await page.goto("/");
    await expect(nav(page).getByText("No Workspaces", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^New Session/ })).toHaveCount(0);
    await expect(nav(page).getByRole("heading")).toHaveCount(0);
    await showArchived(page);
    await expect(nav(page).getByText("No Archived Sessions", { exact: true })).toBeVisible();
    await expect(nav(page).getByRole("heading")).toHaveCount(0);
  });

  test("Add Workspace adds the folder at an absolute path", async ({ page, oxd }) => {
    await page.goto("/");
    await showArchived(page);
    await expect(nav(page).getByText("No Archived Sessions", { exact: true })).toBeVisible();
    const creates = recorded(page, "workspace/create");
    const addWorkspace = button(page, "Add Workspace");
    const dialog = page.getByRole("dialog", { name: "Add Workspace" });
    const field = dialog.getByRole("textbox", { name: "Absolute path on Mac" });
    const add = dialog.getByRole("button", { name: "Add", exact: true });
    await addWorkspace.click();
    await expect(dialog.getByRole("textbox", { name: "Absolute path on Mac" })).toBeVisible();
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

    const path = join(oxd.dir, "harbor");
    await mkdir(path);
    await addWorkspace.click();
    await expect(field).toHaveValue("");
    await field.fill(path);
    await expect(add).toBeEnabled();
    await field.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(archivedToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(nav(page).getByRole("heading")).toHaveText(["harbor"]);
    expect(creates).toEqual([{ path }]);

    // Adding an already registered folder switches sections without duplicating it.
    await showArchived(page);
    await addWorkspace.click();
    await field.fill(path);
    await add.click();
    await expect(dialog).toHaveCount(0);
    await expect(archivedToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(nav(page).getByRole("heading")).toHaveText(["harbor"]);
    expect(creates).toEqual([{ path }, { path }]);

    await disconnect(page);
    await expect(page.getByRole("status").filter({ hasText: "Connecting…" })).toBeVisible();
    await page.route("**/rpc?*", (route) => route.abort());
    await addWorkspace.click();
    await field.fill(join(oxd.dir, "cove"));
    await add.click();
    const failed = page.getByRole("alertdialog", { name: "Can’t Add Workspace" });
    const ok = failed.getByRole("button", { name: "OK" });
    await expect(ok).toBeFocused();
    await ok.click();
    await expect(failed).toHaveCount(0);
  });
});

// A child's opening task comes from its parent.
const task = (from: string, from_label: string, finished: boolean) => [
  { type: "message", from, from_label, text: "Review the changes." },
  ...(finished ? [{ type: "done", text: "Done." }] : []),
];
const families = {
  histories: {
    Au2Por00aaa: task("Au1Roo00aaa", "Root", true),
    Au4Cac00aaa: task("Au1Roo00aaa", "Root", true),
    Ba2Sti00aaa: task("Ba1Gat00aaa", "Gateway", true),
    Ba5Rat00aaa: task("Ba1Gat00aaa", "Gateway", true),
    Ba3App00aaa: task("Ba2Sti00aaa", "Stitching", false),
    Ba4Res00aaa: task("Ba2Sti00aaa", "Stitching", true),
  },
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
          children: [
            { id: "Au6Kid00aaa", label: "Shelved kid", state: "parked", archived: true, unread: true, ago: 190 },
          ],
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
};

const family = (page: Page, title: string) =>
  page
    .getByRole("listitem")
    .filter({ has: button(page, title) })
    .getByRole("button", { name: /^(Show|Hide) Child Sessions$/ });

test.describe("families", () => {
  test.use({ scene: families });

  test("opens families by default, closes them from their chevrons, and selects parents separately", async ({
    page,
  }, info) => {
    await page.goto("/");
    const aurora = titles(page, "aurora");
    const basalt = titles(page, "basalt");
    const auroraOpen = ["Root", "Cache builds", "Port services", "Bazel rules"];
    const basaltOpen = ["Solo", "Gateway", "Rate limit", "Stitching", "Resolvers", "Approve"];
    await expect(aurora).toHaveText(auroraOpen);
    await expect(basalt).toHaveText(basaltOpen);
    await family(page, "Stitching").click();
    await expect(basalt).toHaveText(["Solo", "Gateway", "Rate limit", "Stitching", "Approve"]);
    await expect(family(page, "Gateway")).toHaveAttribute("aria-expanded", "true");
    await family(page, "Stitching").click();
    await expect(basalt).toHaveText(basaltOpen);
    const root = family(page, "Root");
    await expect(root).toHaveAccessibleName("Hide Child Sessions");
    await expect(root).toHaveAttribute("aria-expanded", "true");
    await root.click();
    await expect(aurora).toHaveText(["Root", "Port services", "Bazel rules"]);
    await expect(root).toHaveAccessibleName("Show Child Sessions");
    await expect(root).toHaveAttribute("aria-expanded", "false");
    await expect(page).not.toHaveURL(/#/);
    await expect(button(page, "Root")).not.toHaveAttribute("aria-current");
    await expect(nav(page)).toBeVisible();
    await root.click();
    await expect(aurora).toHaveText(auroraOpen);
    await family(page, "Gateway").click();
    await expect(basalt).toHaveText(["Solo", "Gateway", "Stitching", "Resolvers", "Approve"]);
    await page.reload();
    await expect(aurora).toHaveText(auroraOpen);
    await expect(basalt).toHaveText(basaltOpen);
    await button(page, "Root").click();
    await expect(page).toHaveURL(/#Au1Roo00aaa$/);
    await expect(page.getByRole("heading", { name: "Root", exact: true })).toBeVisible();
    if (info.project.name === "phone") await button(page, "Back").click();
    await expect(root).toHaveAttribute("aria-expanded", "true");
    await expect(aurora).toHaveText(auroraOpen);
  });

  test("keeps focus on a child row focused while its family opens", async ({ page }) => {
    await page.goto("/");
    const root = family(page, "Root");
    await root.click();
    await expect(titles(page, "aurora")).toHaveText(["Root", "Port services", "Bazel rules"]);
    await root.click();
    const child = button(page, "Cache builds");
    await child.focus();
    await expect(child).toBeFocused();
    // Wait for the opening to finish and the sidebar to settle on its layout.
    await page.evaluate(async () => {
      const timed = document.getAnimations().filter((a) => a.timeline === document.timeline);
      const ending = timed.filter((a) => a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY);
      await Promise.all(ending.map((a) => a.finished.catch(() => undefined)));
      for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
    });
    await expect(child).toBeFocused();
  });

  test("closed families show just the path to a running, waiting, or unread child", async ({ page, oxd }) => {
    await page.goto("/");
    const aurora = titles(page, "aurora");
    const path = ["Root", "Port services", "Bazel rules"];
    const session_id = "Au3Baz00aaa";
    await family(page, "Root").click();
    await expect(aurora).toHaveText(path);
    await expect(button(page, "Bazel rules")).toHaveAccessibleDescription("Running");
    await oxd.rpc("session/interrupt", { session_id });
    await expect(button(page, "Bazel rules")).toHaveAccessibleDescription("Unread");
    await expect(aurora).toHaveText(path);
    await markRead(oxd, session_id);
    await expect(aurora).toHaveText(["Root"]);
    await oxd.rpc("session/send", { session_id, text: 'approve Read {"file_path":"README.md"}' });
    await expect(button(page, "Bazel rules")).toHaveAccessibleDescription("Waiting");
    await expect(aurora).toHaveText(path);
    const {
      approvals: [approval],
    } = await oxd.rpc("session/get", { session_id });
    await oxd.rpc("session/approve", { session_id, request_id: approval.request_id, response: { behavior: "allow" } });
    await expect(button(page, "Bazel rules")).toHaveAccessibleDescription("Unread");
    await expect(aurora).toHaveText(path);
    await expect(family(page, "Root")).toHaveAttribute("aria-expanded", "false");
    await expect(family(page, "Port services")).toHaveAttribute("aria-expanded", "true");
    await markRead(oxd, session_id);
    await expect(aurora).toHaveText(["Root"]);
  });

  test("Archived lists archived families with their children", async ({ page, oxd }) => {
    await page.goto("/");
    await showArchived(page);
    await expect(nav(page).getByRole("heading")).toHaveText(["aurora"]);
    const aurora = titles(page, "aurora");
    await expect(aurora).toHaveText(["Shelved", "Shelved kid"]);
    await family(page, "Shelved").click();
    await expect(aurora).toHaveText(["Shelved", "Shelved kid"]);
    await markRead(oxd, "Au6Kid00aaa");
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
    await show(page, "Port services");
    await expect(menu(page, "Port services").getByRole("menuitem")).toHaveText(["Archive", "Delete…"]);
    await expect(item(page, "Archive")).toBeDisabled();
    await expect(item(page, "Delete…")).toBeEnabled();
    await page.keyboard.press("Escape");
    await show(page, "Cache builds");
    await expect(menu(page, "Cache builds").getByRole("menuitem")).toHaveText(["Unarchive", "Delete…"]);
    for (const name of ["Unarchive", "Delete…"]) await expect(item(page, name)).toBeEnabled();
    await showArchived(page);
    await show(page, "Shelved kid");
    await expect(item(page, "Unarchive")).toBeDisabled();
    await expect(item(page, "Delete…")).toBeEnabled();
    await showArchived(page, false);
    const row = button(page, "Solo");
    const touch = { pointerType: "touch", isPrimary: true, clientX: 150, clientY: 160 };
    await row.dispatchEvent("pointerdown", touch);
    await expect(solo).toBeVisible();
    await row.dispatchEvent("pointerup", touch);
    await row.dispatchEvent("click");
    await expect(solo.getByRole("menuitem")).toHaveText(topItems);
    await expect(page).not.toHaveURL(/#/);
    await archivedToggle(page).click();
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
    await oxd.rpc("session/send", { session_id: "Ba6Sol00aaa", text: "wait 60000" });
    await oxd.rpc("session/interrupt", { session_id: "Ba6Sol00aaa" });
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
    await showArchived(page);
    await act("Unarchive");
    await expect(button(page, "Solo")).toHaveCount(0);
    await showArchived(page, false);
    await expect(button(page, "Solo")).toBeVisible();
  });

  test("Delete… confirms before deleting the family", async ({ page }) => {
    await page.goto("/");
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

  test("a failed action shows an alert with OK", async ({ page, oxd }) => {
    await page.goto("/");
    await show(page, "Resolvers");
    await page.route("**/rpc?*", async (route) => {
      if (route.request().postDataJSON().method === "session/archive") {
        await oxd.rpc("session/send", { session_id: "Ba4Res00aaa", text: "approve Read {}" });
      }
      await route.continue();
    });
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

test.describe("archive cleanup warning", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 400,
          sessions: [{ id: "At1Wor00aaa", label: "Update the index", state: "idle", worktree: true, ago: 60 }],
        },
      ],
    },
  });
  test("shows the warning after archiving when the repository moved", async ({ page, oxd }) => {
    await page.goto("/");
    const row = button(page, "Update the index");
    if (test.info().project.name === "desktop") {
      await row.click();
      await expect(page).toHaveURL(/#At1Wor00aaa$/);
    }
    await show(page, "Update the index");
    await rename(join(oxd.dir, "Developer/atlas"), join(oxd.dir, "Developer/moved"));
    const request = sent(page, "session/archive");
    await item(page, "Archive").click();
    expect(await request).toEqual({ session_id: "At1Wor00aaa" });
    const alert = page.getByRole("alertdialog", { name: "Session Archived — Worktree Cleanup Incomplete" });
    await expect(alert).toHaveAccessibleDescription(/Worktree cleanup failed at .*At1Wor00aaa/);
    const ok = alert.getByRole("button", { name: "OK" });
    await expect(ok).toBeFocused();
    await ok.click();
    await expect(alert).toHaveCount(0);
    await expect(page).not.toHaveURL(/#/);
    await showArchived(page);
    await expect(row).toBeVisible();
  });
});

test.describe("menu dialogs", () => {
  test.use({
    scene: {
      directories: { Co3Kid00aaa: { file_contents: { "work.txt": "Uncommitted work.\n" } } },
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
              ago: 50,
              children: [{ id: "Co3Kid00aaa", label: "Draft", state: "parked", worktree: true, ago: 40 }],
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

  test("Rename… renames the session", async ({ page }) => {
    await page.goto("/");
    const renames = recorded(page, "session/rename");
    const dialog = page.getByRole("dialog", { name: "Rename Session" });
    const field = dialog.getByRole("textbox", { name: "Title" });
    const rename = dialog.getByRole("button", { name: "Rename" });
    await show(page, "Tidy up");
    await item(page, "Rename…").click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Tidy up");
    await page.keyboard.type("Typed");
    await expect(field).toHaveValue("Typed");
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
    await page.route("**/rpc?*", (route) =>
      route.request().postDataJSON().method === "session/rename" ? route.abort() : route.continue(),
    );
    await rename.click();
    const failed = page.getByRole("alertdialog", { name: "Can’t Rename Session" });
    await expect(failed.getByRole("button", { name: "OK" })).toBeFocused();
    await failed.getByRole("button", { name: "OK" }).click();
    await expect(failed).toHaveCount(0);
  });

  test("Archiving a worktree that holds work confirms first", async ({ page, oxd }) => {
    await page.goto("/");
    const archives = recorded(page, "session/archive");
    const row = button(page, "Work in progress");
    const dialog = page.getByRole("alertdialog", { name: "Archive “Work in progress” anyway?" });
    const archive = async () => {
      await show(page, "Work in progress");
      await item(page, "Archive").click();
      await expect(dialog).toHaveAccessibleDescription(
        `The worktree has uncommitted changes (${oxd.dir}/worktrees/Co3Kid00aaa). Archiving discards unsaved work in every worktree owned by this session or its descendants. You can’t undo this action.`,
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
    await showArchived(page);
    await expect(row).toBeVisible();

    // Once restored, the checkout has no discarded work, so archiving again needs no confirmation.
    await show(page, "Work in progress");
    await item(page, "Unarchive").click();
    await expect(row).toHaveCount(0);
    await showArchived(page, false);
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

  test("the workspace heading's menu removes an empty workspace", async ({ page }) => {
    await page.goto("/");
    const removes = recorded(page, "workspace/remove");
    const remove = item(page, "Remove Workspace…");
    await heading(page, "empty").click({ button: "right" });
    const emptyMenu = menu(page, "empty");
    await expect(emptyMenu.getByRole("menuitem")).toHaveCount(3);
    for (const name of ["New Session", "Rename…", "Remove Workspace…"]) {
      await expect(emptyMenu.getByRole("menuitem", { name, exact: true })).toBeVisible();
    }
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
    await page.route("**/rpc?*", (route) =>
      route.request().postDataJSON().method === "workspace/remove" ? route.abort() : route.continue(),
    );
    await page.getByRole("alertdialog", { name: "Remove “spare”?" }).getByRole("button", { name: "Remove" }).click();
    const failed = page.getByRole("alertdialog", { name: "Can’t Remove Workspace" });
    await expect(failed.getByRole("button", { name: "OK" })).toBeFocused();
    await failed.getByRole("button", { name: "OK" }).click();
    await expect(failed).toHaveCount(0);
  });

  test("the workspace heading's menu renames a workspace", async ({ page }, info) => {
    await page.goto("/");
    const renames = recorded(page, "workspace/rename");
    const dialog = page.getByRole("dialog", { name: "Rename Workspace" });
    const field = dialog.getByRole("textbox", { name: "Name" });
    const rename = dialog.getByRole("button", { name: "Rename", exact: true });
    const open = async (name: string) => {
      await heading(page, name).click({ button: "right" });
      await menu(page, name).getByRole("menuitem", { name: "Rename…" }).click();
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(name);
    };
    await open("cobalt");
    await expect(dialog).toHaveAccessibleDescription("Leave the name empty to use the folder name, “cobalt”.");
    await page.keyboard.type("Copper");
    await expect(field).toHaveValue("Copper");
    const long = "0123456789".repeat(5);
    await field.fill("");
    await page.keyboard.type(long.slice(0, 49));
    await expect(field).toHaveValue(long.slice(0, 48));
    await field.fill("Copper");
    await field.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(heading(page, "Copper")).toBeVisible();
    await expect(heading(page, "cobalt")).toHaveCount(0);
    expect(renames).toEqual([{ workspace_id: "ws-cobalt", name: "Copper" }]);

    await heading(page, "Copper").click({ button: "right" });
    await expect(menu(page, "Copper")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page, "Copper")).toHaveCount(0);
    await newSessionIn(page, "Copper").click();
    await expect(button(page, "Workspace")).toHaveText("Copper");
    if (info.project.name === "phone") await button(page, "Back").click();
    await page.reload();
    await expect(heading(page, "Copper")).toBeVisible();

    await open("Copper");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await open("Copper");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(renames).toHaveLength(1);

    await open("Copper");
    await field.fill("");
    await expect(rename).toBeEnabled();
    await rename.click();
    await expect(dialog).toHaveCount(0);
    await expect(heading(page, "cobalt")).toBeVisible();
    expect(renames.at(-1)).toEqual({ workspace_id: "ws-cobalt", name: "" });

    await open("cobalt");
    await page.route("**/rpc?*", (route) =>
      route.request().postDataJSON().method === "workspace/rename" ? route.abort() : route.continue(),
    );
    await page.keyboard.type("Copper");
    await rename.click();
    const failed = page.getByRole("alertdialog", { name: "Can’t Rename Workspace" });
    await expect(failed.getByRole("button", { name: "OK" })).toBeFocused();
    await failed.getByRole("button", { name: "OK" }).click();
    await expect(failed).toHaveCount(0);
    await expect(heading(page, "cobalt")).toBeVisible();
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
            { id: "Mk7She00aaa", label: "Shelved and unread", state: "parked", archived: true, unread: 4, ago: 60 },
            { id: "Mk8She00aaa", label: "Shelved two days ago", state: "parked", archived: true, ago: 3000 },
          ],
        },
      ],
    },
  });

  test("keeps the status dot on the row and its age in the title tooltip", async ({ page }) => {
    await page.goto("/");
    async function expectRow(title: string, status: string, age: string) {
      const row = button(page, title);
      await expect(row).toHaveAccessibleDescription(status);
      await expect(row).toHaveAttribute("title", age);
      await expect(nav(page).getByText(age, { exact: true })).toHaveCount(0);
    }
    await expectRow("Approve the migration", "Waiting", "50m");
    await expectRow("Running and unread", "Running", "40m");
    await expectRow("Background and unread", "Unread", "30m");
    await expectRow("Background alone", "Background Work", "20m");
    await expectRow("Parked", "Idle", "6h");
    await expectRow("Idle", "Idle", "now");
    await showArchived(page);
    await expectRow("Shelved and unread", "Unread", "1h");
    await expectRow("Shelved two days ago", "Archived", "2d");

    await showArchived(page, false);
    const dot = page.getByRole("img", { name: "Running", exact: true });
    await expect(dot).toBeVisible();
    // A click over the dot belongs to the row, not the dot itself.
    await dot.click({ force: true });
    await expect(page).toHaveURL(/#Mk2Run00aaa$/);
  });

  test("updates ages every minute", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    const idle = button(page, "Idle");
    await expect(idle).toHaveAttribute("title", "now");
    await page.clock.fastForward("01:00");
    await expect(idle).toHaveAttribute("title", "1m");
  });
});
