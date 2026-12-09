import type { Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const sent = (page: Page, method: string) =>
  page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/rpc" && r.postDataJSON().method === method,
  );
const phone = () => test.info().project.name !== "desktop";
const sessions = [
  { id: "a", label: "Alpha", state: "parked", ago: 1, accept_prompts: true },
  { id: "b", label: "Beta", state: "running", ago: 2, accept_prompts: true },
  {
    id: "c",
    label: "Archived notes",
    state: "parked",
    ago: 3,
    archived: true,
    children: [{ id: "d", label: "Archived child", state: "parked", ago: 4, archived: true }],
  },
  { id: "e", label: "Refused", state: "idle", ago: 5 },
  { id: "f", label: "Approval", state: "requires_action", ago: 6, accept_prompts: true },
  { id: "g", label: "Question", state: "requires_action", ago: 7, accept_prompts: true },
];
test.use({
  scene: {
    workspaces: [{ name: "atlas", ago: 60, sessions }],
    approvals: {
      f: { tool: "Read", input: { file_path: "/notes" } },
      g: {
        tool: "AskUserQuestion",
        input: {
          questions: [{ question: "Which notes?", options: [{ label: "Field notes" }, { label: "Other notes" }] }],
        },
      },
    },
  },
});

test("edits multiline text, sends exact text and keeps the action reachable", async ({ page }, info) => {
  await page.goto("/#a");
  const editor = message(page);
  const send = button(page, "Send");
  const requests: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.postDataJSON().method === "session/send") requests.push(r.postDataJSON().params);
  });
  await expect(editor).toBeEditable();
  await expect(send).toBeDisabled();
  await page.screenshot({ path: info.outputPath("blank.png") });
  await editor.press("Enter");
  await expect(send).toBeDisabled();
  await editor.fill("  first");
  await editor.press(phone() ? "Enter" : "Shift+Enter");
  await page.keyboard.insertText("second  ");
  await expect(editor).toHaveValue("  first\nsecond  ");
  await expect(send).toBeEnabled();
  await page.screenshot({ path: info.outputPath("multiline.png") });
  await editor.fill(`${"long wrapped text ".repeat(30)}\n${"another line\n".repeat(10)}`);
  await editor.press("End");
  await page.keyboard.insertText("end");
  await expect(send).toBeInViewport();
  await page.screenshot({ path: info.outputPath("capped.png") });
  await editor.fill("  first\nsecond  ");
  const request = sent(page, "session/send");
  if (phone()) await send.click();
  else await editor.press("Enter");
  expect((await request).postDataJSON().params).toEqual({ session_id: "a", text: "  first\nsecond  " });
  await expect(page.getByRole("group", { name: "Queued input" })).toHaveText(/first\s+second/);
  await expect(editor).toHaveValue("");
  await expect(editor).toBeFocused();
  await expect(button(page, "Stop")).toBeEnabled();
  expect(requests).toEqual([{ session_id: "a", text: "  first\nsecond  " }]);
  await page.screenshot({ path: info.outputPath("working.png") });
});

test("stops a working turn without losing the unsent text", async ({ page, oxd }) => {
  await page.goto("/#b");
  const editor = message(page);
  const stop = button(page, "Stop");
  const send = button(page, "Send");
  const menu = page.getByRole("menu", { name: "Message Actions" });
  const restart = () => oxd.notify("session/update", { session_id: "b", type: "state", state: "running" });
  await expect(stop).toBeEnabled();
  await editor.fill("draft");
  await expect(send).toBeEnabled();
  await send.click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await send.click({ button: "right" });
  const first = sent(page, "session/interrupt");
  await menu.getByRole("menuitem", { name: "Stop" }).click();
  expect((await first).postDataJSON().params).toEqual({ session_id: "b" });
  await expect(editor).toHaveValue("draft");
  await restart();
  const touch = { pointerType: "touch", isPrimary: true, clientX: 150, clientY: 160 };
  await send.dispatchEvent("pointerdown", touch);
  await expect(menu).toBeVisible();
  await send.dispatchEvent("pointerup", touch);
  await send.dispatchEvent("click");
  await expect(editor).toHaveValue("draft");
  await expect(menu).toBeVisible();
  const second = sent(page, "session/interrupt");
  await menu.getByRole("menuitem", { name: "Stop" }).click();
  await second;
  await restart();
  await editor.fill("");
  await expect(stop).toBeEnabled();
  const third = sent(page, "session/interrupt");
  await stop.click();
  await third;
  await expect(send).toBeDisabled();
  await restart();
  await expect(stop).toBeEnabled();
  await editor.fill("keep this");
  const fourth = sent(page, "session/interrupt");
  await editor.press("Escape");
  await fourth;
  await expect(editor).toHaveValue("keep this");
  await expect(send).toBeEnabled();
  const interrupts: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.postDataJSON().method === "session/interrupt")
      interrupts.push(r.postDataJSON().params);
  });
  await editor.press("Escape");
  await restart();
  if (phone()) {
    await button(page, "Files").click();
    await expect(message(page)).toBeHidden();
    await page.keyboard.press("Escape");
    await button(page, "Back").click();
  } else {
    await button(page, "Add Workspace").click();
    await expect(page.getByRole("dialog", { name: "Add Workspace" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await expect(editor).toHaveValue("keep this");
  await editor.fill("");
  await expect(stop).toBeEnabled();
  expect(interrupts).toEqual([]);
});

test("restores a refused send ahead of text typed during the request", async ({ page }) => {
  await page.goto("/#e");
  const editor = message(page);
  const send = button(page, "Send");
  let gate = Promise.withResolvers<void>();
  await page.route("**/rpc?*", async (route) => {
    if (route.request().postDataJSON().method === "session/send") await gate.promise;
    await route.continue();
  });
  await editor.fill("first");
  const request = sent(page, "session/send");
  await send.click();
  await request;
  await expect(editor).toHaveValue("");
  await editor.fill("next");
  await expect(send).toBeDisabled();
  gate.resolve();
  await expect(page.getByRole("alert")).toHaveText("the stand-in oxd runs no harness");
  await expect(editor).toHaveValue("first\nnext");
  gate = Promise.withResolvers<void>();
  const retry = sent(page, "session/send");
  await send.click();
  await retry;
  await expect(page.getByRole("alert")).toHaveCount(0);
  gate.resolve();
  await expect(page.getByRole("alert")).toHaveText("the stand-in oxd runs no harness");
  await expect(editor).toHaveValue("first\nnext");
});

for (const [id, name] of [
  ["f", "approval"],
  ["g", "question"],
]) {
  test(`sends while a ${name} is pending and restores a second queued send`, async ({ page }) => {
    await page.goto(`/#${id}`);
    const editor = message(page);
    await expect(button(page, "Stop")).toBeEnabled();
    await editor.fill("first queued");
    await button(page, "Send").click();
    await expect(page.getByRole("group", { name: "Queued input" })).toHaveText("first queued");
    await editor.fill("second queued");
    await button(page, "Send").click();
    await expect(page.getByRole("alert")).toHaveText("session is busy");
    await expect(editor).toHaveValue("second queued");
  });
}

test("keeps drafts across selection and reload, and removes accepted text", async ({ page }) => {
  const editor = message(page);
  await page.goto("/");
  await button(page, "Alpha").click();
  await editor.fill("alpha draft");
  if (phone()) await button(page, "Back").click();
  await button(page, "Beta").click();
  await expect(editor).toHaveValue("");
  await editor.fill("beta draft");
  if (phone()) await button(page, "Back").click();
  await button(page, "Alpha").click();
  await expect(editor).toHaveValue("alpha draft");
  await page.reload();
  await expect(editor).toHaveValue("alpha draft");
  await button(page, "Send").click();
  await expect(button(page, "Stop")).toBeEnabled();
  await editor.fill("next draft");
  await expect(button(page, "Send")).toBeEnabled();
  await page.reload();
  await expect(editor).toHaveValue("next draft");
});

test("offers Unarchive instead of editing an archived session", async ({ page }, info) => {
  await page.goto("/#d");
  await expect(message(page)).toBeDisabled();
  await expect(button(page, "Send")).toBeDisabled();
  await expect(button(page, "Unarchive")).toBeDisabled();
  if (phone()) await button(page, "Back").click();
  await page.getByRole("radio", { name: "Archived" }).check();
  await button(page, "Archived notes").click();
  await expect(button(page, "Unarchive")).toBeEnabled();
  await page.screenshot({ path: info.outputPath("archived.png") });
  const request = sent(page, "session/unarchive");
  await button(page, "Unarchive").click();
  expect((await request).postDataJSON().params).toEqual({ session_id: "c" });
  await expect(message(page)).toBeEditable();
});
