import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ask,
  expect,
  gitRepo,
  hold,
  location,
  menuItem,
  newSession,
  newSessionButton,
  openMenu,
  prompt,
  replies,
  send,
  sessionButton,
  sessionId,
  sessionItem,
  sessions,
  test,
  workspaceSection,
} from "./ui";

test("Active and Workspaces share a workspace's disclosure", async ({ ox: page, services }) => {
  await newSession(page, "current session");
  const group = workspaceSection(page, services.workspace).getByRole("button", { name: basename(services.workspace) });
  await group.click();
  await expect(sessionButton(page, "current session")).toHaveCount(0);
  await page.getByRole("radio", { name: "Active" }).check();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await group.click();
  await expect(sessionButton(page, "current session")).toBeVisible();
  await page.getByRole("radio", { name: "Workspaces" }).check();
  await expect(group).toHaveAttribute("aria-expanded", "true");
});

test("Active leaves out empty workspaces", async ({ ox: page, services }) => {
  await page.getByRole("radio", { name: "Active" }).check();
  await expect(workspaceSection(page, services.workspace)).toHaveCount(0);
  await expect(sessions(page).getByText("No Active Sessions")).toBeVisible();
});

test("Rename trims the title and shows it before oxd answers", async ({ ox: page }) => {
  await newSession(page, "original");
  await menuItem(await openMenu(sessionItem(page, "original")), "Rename…").click();
  const dialog = page.getByRole("alertdialog", { name: "Rename Session" });
  const title = dialog.getByRole("textbox", { name: "Title" });
  const rename = dialog.getByRole("button", { name: "Rename" });
  await expect(title).toHaveValue("original");
  await title.fill("  ");
  await expect(rename).toBeDisabled();
  const held = await hold(page, "session/rename");
  await title.fill("  changed title  ");
  await rename.click();
  await held.arrived;
  await expect(sessionButton(page, "changed title")).toBeVisible();
  held.release();
  await expect(menuItem(await openMenu(sessionItem(page, "changed title")), "Rename…")).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(sessionButton(page, "changed title")).toBeVisible();
});

test("Previous and Next Session step through visible rows", async ({ ox: page }) => {
  await newSession(page, "older");
  await newSession(page, "newer");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(sessionButton(page, "older")).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(sessionButton(page, "newer")).toHaveAttribute("aria-current", "page");
});

test("a waiting session describes its state", async ({ ox: page }) => {
  await newSession(page, "waiting session");
  await ask(page, "Bash", "{}");
  await expect(sessionButton(page, "waiting session")).toHaveAccessibleDescription("Waiting on you");
});

test("archiving a worktree with unsaved work asks before discarding it", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  await newSessionButton(page).click();
  await expect(location(page)).toHaveValue("worktree");
  await prompt(page).fill("unsaved work");
  await send(page).click();
  await expect(replies(page)).toHaveText(["You said: unsaved work"]);
  writeFileSync(join(services.worktrees, sessionId(page), "new-file.txt"), "unsaved\n");
  await menuItem(await openMenu(sessionItem(page, "unsaved work")), "Archive").click();
  const confirm = page.getByRole("alertdialog", { name: "Archive “unsaved work” anyway?" });
  await expect(confirm).toHaveAccessibleDescription(
    /worktree has uncommitted changes.*Archiving deletes the worktree and this work/,
  );
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(sessionButton(page, "unsaved work")).toBeVisible();
  await menuItem(await openMenu(sessionItem(page, "unsaved work")), "Archive").click();
  await confirm.getByRole("button", { name: "Archive" }).click();
  await expect(sessionButton(page, "unsaved work")).toHaveCount(0);
  await page.getByRole("radio", { name: "Archived" }).check();
  await expect(sessionButton(page, "unsaved work")).toHaveAccessibleDescription(/^Archived/);
});

test("selecting an unread session marks the turn read", async ({ ox: page }) => {
  await newSession(page, "unread session");
  const id = sessionId(page);
  // The other session is selected when the unread turn arrives.
  const turn = await hold(page, "session/send");
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("unread turn");
  await prompt.press("Enter");
  await turn.arrived;
  await newSession(page, "other session");
  turn.release();
  await expect(sessionButton(page, "unread session")).toHaveAccessibleDescription(/Unread/);
  const read = await hold(page, "session/mark_read", { session_id: id });
  await sessionButton(page, "unread session").click();
  await read.arrived;
  await expect(sessionButton(page, "unread session")).not.toHaveAccessibleDescription(/Unread/);
  read.release();
});
