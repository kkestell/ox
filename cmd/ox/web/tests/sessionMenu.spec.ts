import type { Page } from "@playwright/test";
import { advance, claudeScript } from "./claude.ts";
import { expect, test } from "./oxd.ts";
import { openSessionMenu, sessionActions } from "./sessionMenu.ts";
import { showArchived } from "./sidebar.ts";

const phone = () => test.info().project.name === "phone";
const sessions = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const request = (page: Page, method: string) =>
  page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/rpc" && r.postDataJSON().method === method,
  );

async function expectClosed(page: Page) {
  await expect(page).toHaveURL((url) => url.hash === "");
  await expect(sessions(page)).toBeVisible();
  await expect(sessionActions(page)).toHaveCount(0);
  if (!phone()) await expect(heading(page, "No Session Selected")).toBeVisible();
}

test.use({
  scene: {
    workspaces: [
      {
        name: "atlas",
        ago: 60,
        sessions: [
          {
            id: "root",
            label: "Root",
            state: "parked",
            ago: 3,
            children: [{ id: "child", label: "Child", state: "parked", ago: 2 }],
          },
          { id: "busy", label: "Busy", state: "running", ago: 1 },
        ],
      },
    ],
  },
});

test("header actions rename, archive and delete the selected session", async ({ page }) => {
  await page.goto("/#root");
  await expect(heading(page, "Root")).toBeVisible();
  const menu = await openSessionMenu(page);
  await expect(sessionActions(page)).toHaveAttribute("aria-expanded", "true");
  await expect(menu.getByRole("menuitem", { name: "Pin", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: /^(Files|Processes)$/ })).toHaveCount(0);
  if (phone()) {
    await expect(page.getByRole("dialog", { name: "Session Actions" }).getByRole("heading")).toHaveText(
      "Session Actions",
    );
    await button(page, "Close").click();
  } else {
    await page.keyboard.press("Escape");
    await expect(sessionActions(page)).toBeFocused();
  }
  await expect(button(page, "Files")).toBeEnabled();
  await expect(button(page, "Processes")).toBeEnabled();
  await expect(menu).toHaveCount(0);
  await expect(sessionActions(page)).toHaveAttribute("aria-expanded", "false");
  await openSessionMenu(page);
  await menu.getByRole("menuitem", { name: "Rename…" }).click();
  const rename = page.getByRole("dialog", { name: "Rename Session" });
  const title = rename.getByRole("textbox", { name: "Title" });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Root");
  await page.keyboard.type("Renamed root");
  const renamed = request(page, "session/rename");
  await rename.getByRole("button", { name: "Rename" }).click();
  expect((await renamed).postDataJSON().params).toEqual({ session_id: "root", title: "Renamed root" });
  await expect(heading(page, "Renamed root")).toBeVisible();
  await expect(page).toHaveURL(/#root$/);

  await openSessionMenu(page);
  const archived = request(page, "session/archive");
  await menu.getByRole("menuitem", { name: "Archive", exact: true }).click();
  expect((await archived).postDataJSON().params).toEqual({ session_id: "root" });
  await expectClosed(page);
  await expect(sessions(page).getByRole("button", { name: "Renamed root" })).toHaveCount(0);
  await showArchived(page);
  await sessions(page).getByRole("button", { name: "Renamed root", exact: true }).click();
  await expect(heading(page, "Renamed root")).toBeVisible();
  await openSessionMenu(page);
  await expect(menu.getByRole("menuitem", { name: "Archive", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Unarchive" })).toBeEnabled();
  await menu.getByRole("menuitem", { name: "Delete…" }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Delete “Renamed root”?" });
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(heading(page, "Renamed root")).toBeVisible();
  await expect(page).toHaveURL(/#root$/);
  await openSessionMenu(page);
  await menu.getByRole("menuitem", { name: "Delete…" }).click();
  const destroyed = request(page, "session/destroy");
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  expect((await destroyed).postDataJSON().params).toEqual({ session_id: "root" });
  await expectClosed(page);
  await expect(sessions(page).getByRole("button", { name: "Renamed root" })).toHaveCount(0);
});

test.describe("configuring a session", () => {
  test.use({
    scene: {
      workspaces: [
        { name: "atlas", ago: 60, sessions: [{ id: "a", label: "Release notes", state: "parked", ago: 3 }] },
      ],
    },
    claude: async ({ scene: _scene }, use, info) =>
      use(
        claudeScript(
          info,
          `take()
emit({"type":"result", "subtype":"success", "result":"Done."})
emit({"type":"system", "subtype":"session_state_changed", "state":"idle"})
change = receive()
step()
emit({"type":"control_response", "response":{"subtype":"success", "request_id":change["request_id"]}})`,
        ),
      ),
  });

  test("Archive waits for an idle session's effort change, including after reload", async ({ page, oxd }, info) => {
    await oxd.rpc("session/send", { session_id: "a", text: "Review the release notes." });
    await expect.poll(async () => (await oxd.rpc("session/get", { session_id: "a" })).state).toBe("idle");
    await page.goto("/#a");
    const archive = page.getByRole("menuitem", { name: "Archive", exact: true });
    await openSessionMenu(page);
    await expect(archive).toBeEnabled();
    await oxd.rpc("session/configure", { session_id: "a", effort: "low" });
    await expect(archive).toBeDisabled();
    await page.reload();
    await expect(page.getByRole("img", { name: "Settings pending" })).toBeVisible();
    if (phone()) await button(page, "Back").click();
    await sessions(page).getByRole("button", { name: "Release notes", exact: true }).click({ button: "right" });
    await expect(archive).toBeDisabled();
    await advance(info);
    await expect(archive).toBeEnabled();
  });
});

test("header uses the existing action eligibility for running and child sessions", async ({ page }) => {
  await page.goto("/#busy");
  await expect(heading(page, "Busy")).toBeVisible();
  const menu = await openSessionMenu(page);
  await expect(menu.getByRole("menuitem", { name: "Archive", exact: true })).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: "Rename…" })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Delete…" })).toBeEnabled();
  await page.goto("/#child");
  await expect(heading(page, "Child")).toBeVisible();
  await expect(menu).toHaveCount(0);
  await openSessionMenu(page);
  await expect(menu.getByRole("menuitem", { name: "Rename…" })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Archive", exact: true })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Delete…" })).toBeEnabled();
});
