import type { Page } from "@playwright/test";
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
  if (phone()) {
    await expect(button(page, "Files")).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Files" })).toBeEnabled();
    await expect(page.getByRole("dialog", { name: "Session Actions" }).getByRole("heading")).toHaveCount(0);
    await expect(menu.getByRole("group", { name: "View" }).getByRole("menuitem")).toHaveText(["Processes", "Files"]);
    await expect(menu.getByRole("group", { name: "Actions" }).getByRole("menuitem")).toHaveText([
      "Rename…",
      "Archive",
      "Delete…",
    ]);
    await button(page, "Close").click();
  } else {
    await expect(menu.getByRole("menuitem", { name: "Files" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sessionActions(page)).toBeFocused();
    await expect(button(page, "Files")).toBeEnabled();
    await expect(button(page, "Processes")).toBeEnabled();
  }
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
