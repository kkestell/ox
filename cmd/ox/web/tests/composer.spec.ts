import type { Page } from "@playwright/test";
import { gif, imageFile, pasteImage, png } from "./imageFiles.ts";
import { expect, test } from "./oxd.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const sent = (page: Page, method: string) =>
  page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/rpc" && r.postDataJSON().method === method,
  );
const phone = () => test.info().project.name !== "desktop";
const command = { process_id: "check", command: "sh check.sh", state: "waiting", started_at: "2026-12-10T08:30:00Z" };
const sessions = [
  {
    id: "h",
    label: "Check",
    state: "running",
    ago: 8,
    accept_prompts: true,
    processes: [command],
    queued: [{ message_id: "steer", text: "old steer" }],
    follow_ups: [
      { message_id: "a", text: "later one" },
      { message_id: "b", text: "later two" },
    ],
  },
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
    histories: {
      b: [{ type: "context", tokens: 250, window: 1000 }],
      h: [
        { type: "prompt", text: "original task" },
        { type: "call", tool: "mcp__ox__shell", input: { command: command.command } },
      ],
      c: [{ type: "context", tokens: 100, window: 1000 }],
    },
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
  const viewport = page.viewportSize();
  if (viewport) {
    await page.setViewportSize({ width: viewport.width, height: 200 });
    await expect(send).toBeInViewport();
    await page.setViewportSize(viewport);
  }
  await editor.fill("second");
  await editor.press("ControlOrMeta+a");
  await editor.press("ControlOrMeta+c");
  await editor.fill("  first\nreplace");
  for (const _ of "replace") await editor.press("Shift+ArrowLeft");
  await editor.press("ControlOrMeta+v");
  await expect(editor).toHaveValue("  first\nsecond");
  await page.keyboard.insertText("  ");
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

test("queues separate turns and edits only until handoff", async ({ page, oxd }, info) => {
  await page.goto("/#b");
  const editor = message(page),
    region = page.getByRole("region", { name: "Queued for later" }),
    edit = region.getByRole("textbox", { name: "Follow-up text" });
  const menu = page.getByRole("menu", { name: "Follow-up Actions" });
  const actions: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") actions.push(r.postDataJSON().method);
  });
  const enqueue = async (text: string, shortcut = false, images = false) => {
    await editor.fill(text);
    if (images) {
      await page.getByLabel("Image files").setInputFiles([imageFile("png"), imageFile("gif")]);
      await expect(page.getByRole("img", { name: "Image 2 of 2" })).toBeVisible();
    }
    await expect(button(page, "Queue")).toBeEnabled();
    const request = sent(page, "session/queue_follow_up");
    if (shortcut && !phone()) await editor.press("Alt+Enter");
    else await button(page, "Queue").click();
    expect((await request).postDataJSON().params).toEqual({
      session_id: "b",
      text,
      ...(images && { images: [png, gif] }),
    });
    await expect(editor).toHaveValue("");
    await expect(editor).toBeFocused();
  };
  await enqueue("First");
  await enqueue("Second", true, true);
  await enqueue("Third");
  await expect(region.getByRole("button")).toHaveText(["First", "Second2 images", "Third"]);
  await editor.fill("Correction");
  await page.reload();
  await expect(editor).toHaveValue("Correction");
  await expect(region.getByRole("button")).toHaveText(["First", "Second2 images", "Third"]);
  const other = await page.context().newPage();
  await other.goto(`${oxd.url}/#b`);
  await expect(other.getByRole("button", { name: "Third" })).toBeVisible();
  const row = region.getByRole("button", { name: /Second/ });
  await row.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Edit" }).click();
  await expect(edit).toBeFocused();
  await edit.fill("discard edit");
  await edit.press("Escape");
  await expect(edit).toHaveCount(0);
  await expect(row).toBeVisible();
  await row.focus();
  await row.press("Enter");
  await menu.getByRole("menuitem", { name: "Edit" }).click();
  await edit.fill("Edited");
  await edit.press(phone() ? "Enter" : "Shift+Enter");
  await page.keyboard.insertText("later");
  await region.getByRole("button", { name: "Remove Image 1" }).click();
  await pasteImage(edit);
  await expect(region.getByRole("img")).toHaveCount(2);
  const save = sent(page, "session/edit_follow_up");
  if (phone()) await region.getByRole("button", { name: "Save" }).click();
  else await edit.press("Enter");
  expect((await save).postDataJSON().params).toEqual({
    session_id: "b",
    message_id: "accepted-2",
    text: "Edited\nlater",
    remove_image_ids: ["image-2-0"],
    images: [gif],
  });
  await expect(editor).toHaveValue("Correction");
  await expect(other.getByRole("button", { name: /Edited/ })).toBeVisible();
  await other.close();
  await page.bringToFront();
  await button(page, "First").click();
  await menu.getByRole("menuitem", { name: "Edit" }).click();
  await edit.fill("Unsent edit to First");
  const third = button(page, "Third");
  await expect(third).toBeEnabled();
  await third.scrollIntoViewIfNeeded();
  const touch = { pointerType: "touch", isPrimary: true, clientX: 145, clientY: 160 };
  await third.dispatchEvent("pointerdown", touch);
  await expect(menu).toBeVisible();
  await third.dispatchEvent("pointerup", touch);
  await third.dispatchEvent("click");
  const remove = sent(page, "session/remove_follow_up");
  await menu.getByRole("menuitem", { name: "Remove" }).click();
  expect((await remove).postDataJSON().params).toEqual({ session_id: "b", message_id: "accepted-3" });
  await expect(third).toHaveCount(0);
  await expect(edit).toHaveValue("Unsent edit to First");
  await region.getByRole("button", { name: "Cancel" }).click();

  await page.screenshot({ path: info.outputPath("follow-ups.png") });
  const steer = sent(page, "session/send");
  if (phone()) await button(page, "Send").click();
  else await editor.press("Enter");
  expect((await steer).postDataJSON().params).toEqual({ session_id: "b", text: "Correction" });
  await expect(page.getByRole("group", { name: "Queued input" })).toHaveText("Correction");
  await expect(region.getByRole("button")).toHaveCount(2);
  await button(page, "First").click();
  await expect(menu).toBeVisible();
  await oxd.notify("session/follow_ups", {
    session_id: "b",
    follow_ups: [{ message_id: "accepted-2", text: "Edited\nlater" }],
  });
  await expect(menu).toHaveCount(0);
  await oxd.notify("session/update", { session_id: "b", type: "prompt", message_id: "accepted-1", text: "First" });
  await region.getByRole("button", { name: /Edited/ }).click();
  await menu.getByRole("menuitem", { name: "Edit" }).click();
  await edit.fill("Too late");
  await oxd.notify("session/follow_ups", { session_id: "b", follow_ups: [] });
  await expect(region).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveText("Follow-up is no longer queued; edits weren't sent");
  expect(
    actions.filter((a) =>
      ["session/send", "session/interrupt", "session/approve", "session/edit_follow_up"].includes(a),
    ),
  ).toEqual(["session/edit_follow_up", "session/send"]);
});

test("steers and stops a working turn without losing the unsent text", async ({ page, oxd }, info) => {
  await page.goto("/#b");
  const editor = message(page);
  const stop = button(page, "Stop");
  const send = button(page, "Send");
  const menu = page.getByRole("menu", { name: "Message Actions" });
  const actions: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const { method } = r.postDataJSON();
    if (["session/send", "session/interrupt", "session/resume", "session/approve"].includes(method))
      actions.push(method);
  });
  const replace = async (text: string) => {
    await expect(editor).toBeEditable();
    await editor.fill(text);
    await expect(send).toBeEnabled();
    await expect(send).toBeInViewport();
    const request = sent(page, "session/send");
    if (phone()) await send.click();
    else await editor.press("Enter");
    expect((await request).postDataJSON().params).toEqual({ session_id: "b", text });
    await expect(page.getByRole("group", { name: "Queued input" })).toHaveText(text);
    await expect(editor).toHaveValue("");
    await expect(stop).toBeEnabled();
  };
  await expect(stop).toBeEnabled();
  await expect(stop).toHaveAccessibleDescription("25% of 1,000 tokens used");
  const transcript = page.getByRole("region", { name: "Transcript" });
  const queue = transcript.getByRole("group", { name: "Queued input" });
  const steer = "Try the smaller change.\nKeep the tests running.";
  await editor.fill(steer);
  const steered = sent(page, "session/send");
  if (phone()) await send.click();
  else await editor.press("Enter");
  expect((await steered).postDataJSON().params).toEqual({ session_id: "b", text: steer });
  await expect(queue).toHaveText(/Try the smaller change\.\s*Keep the tests running\./);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("");
  await page.screenshot({ path: info.outputPath("steer-waiting.png") });
  await oxd.notify("session/update", { session_id: "b", type: "prompt", message_id: "accepted-1", text: steer });
  await expect(queue).toHaveCount(0);
  await expect(transcript.getByRole("paragraph").filter({ hasText: "Try the smaller change." })).toHaveCount(1);
  await page.keyboard.insertText("draft");
  await expect(editor).toHaveValue("draft");
  await page.screenshot({ path: info.outputPath("steer-taken.png") });
  expect(actions).toEqual(["session/send"]);
  await expect(send).toBeEnabled();
  await expect(send).toHaveAccessibleDescription("25% of 1,000 tokens used");
  await send.click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await send.click({ button: "right" });
  const first = sent(page, "session/interrupt");
  await menu.getByRole("menuitem", { name: "Stop" }).click();
  expect((await first).postDataJSON().params).toEqual({ session_id: "b" });
  await expect(editor).toHaveValue("draft");
  await replace("Try the smaller change.");
  await editor.fill("another draft");
  const touch = { pointerType: "touch", isPrimary: true, clientX: 150, clientY: 160 };
  await send.dispatchEvent("pointerdown", touch);
  await expect(menu).toBeVisible();
  await send.dispatchEvent("pointerup", touch);
  await send.dispatchEvent("click");
  await expect(editor).toHaveValue("another draft");
  await expect(menu).toBeVisible();
  const second = sent(page, "session/interrupt");
  await menu.getByRole("menuitem", { name: "Stop" }).click();
  await second;
  await expect(editor).toHaveValue("another draft");
  await replace("Check the caller next.");
  await editor.focus();
  const third = sent(page, "session/interrupt");
  await stop.click();
  await third;
  await expect(send).toBeDisabled();
  await expect(editor).toBeFocused();
  await replace("Stop editing and explain the failure.");
  await editor.fill("/");
  const commands = page.getByRole("listbox", { name: "Commands" });
  await expect(commands).toBeVisible();
  await editor.press("Escape");
  await expect(commands).toHaveCount(0);
  await expect(editor).toHaveValue("/");
  const fourth = sent(page, "session/interrupt");
  await editor.press("Escape");
  await fourth;
  await expect(editor).toBeEditable();
  await expect(editor).toHaveValue("/");
  await editor.fill("/c");
  await expect(commands).toBeVisible();
  await editor.fill("keep this");
  await expect(send).toBeEnabled();
  const interrupts: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.postDataJSON().method === "session/interrupt")
      interrupts.push(r.postDataJSON().params);
  });
  await editor.press("Escape");
  await oxd.notify("session/update", { session_id: "b", type: "state", state: "running" });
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
  expect(actions).toEqual([
    "session/send",
    "session/interrupt",
    "session/send",
    "session/interrupt",
    "session/send",
    "session/interrupt",
    "session/send",
    "session/interrupt",
  ]);
});

for (const ending of ["take", "stop", "escape"]) {
  test(`replaces working input: ${ending}`, async ({ page, oxd }, info) => {
    const actions: string[] = [];
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        [
          "session/send",
          "session/queue_follow_up",
          "session/stop_and_send",
          "session/interrupt",
          "session/resume",
          "session/approve",
          "session/stop_process",
        ].includes(r.postDataJSON().method)
      )
        actions.push(r.postDataJSON().method);
    });
    await page.goto("/#h");
    const editor = message(page),
      later = page.getByRole("region", { name: "Queued for later" }),
      pending = page.getByRole("group", { name: "Queued input" });
    const update = (p: Record<string, unknown>) => oxd.notify("session/update", { session_id: "h", ...p });
    await expect(pending).toHaveText("old steer");
    await expect(later.getByRole("button")).toHaveCount(2);
    await editor.fill("Stop the check.");
    await editor.press(phone() ? "Enter" : "Shift+Enter");
    await page.keyboard.insertText("Summarize the results.");
    const text = "Stop the check.\nSummarize the results.";
    await expect(button(page, "Stop and send")).toBeEnabled();
    await expect(button(page, "Queue")).toBeEnabled();
    if (ending === "take") await page.screenshot({ path: info.outputPath("replacement-draft.png") });
    const request = sent(page, "session/stop_and_send");
    await button(page, "Stop and send").click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "h", text });
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("");
    await expect(button(page, "Stop")).toBeEnabled();
    await expect(later).toHaveCount(0);
    await expect(pending).toHaveText(/Stop the check\.\s*Summarize the results\./);
    if (ending !== "take") {
      if (ending === "stop") await button(page, "Stop").click();
      else {
        await editor.fill("next draft");
        await editor.press("Escape");
        await expect(editor).toHaveValue("next draft");
      }
      await expect(pending).toHaveCount(0);
      await page.reload();
      await expect(editor).toHaveValue(ending === "stop" ? "" : "next draft");
      await expect(page.getByText(/Summarize the results/)).toHaveCount(0);
      expect(actions).toEqual(["session/stop_and_send", "session/interrupt"]);
      return;
    }
    await page.keyboard.insertText("next draft");
    await page.reload();
    await expect(editor).toHaveValue("next draft");
    await expect(pending).toHaveText(/Stop the check/);
    const transcript = page.getByRole("region", { name: "Transcript" });
    await expect(transcript.getByRole("img", { name: "running", exact: true })).toBeVisible();
    if (!phone()) await expect(button(page, "Check")).toHaveAccessibleDescription("Running");
    await button(page, "Processes · 1 running").click();
    await update({
      type: "processes",
      processes: [{ ...command, state: "signaled", signal: 15, stopped: true, finished_at: command.started_at }],
    });
    await expect(page.getByText("Stopped · Signal 15 · check")).toBeVisible();
    await expect(pending).toHaveText(/Stop the check/);
    await update({
      type: "result",
      message_id: "msg-0",
      result: { text: "Interrupted", is_error: true, interrupted: true, stop_requested: true },
    });
    await expect(transcript.getByRole("img", { name: "stopped", exact: true })).toBeVisible();
    await expect(pending).toHaveText(/Stop the check/);
    await update({ type: "prompt", message_id: "accepted-1", text });
    await expect(pending).toHaveCount(0);
    await expect(transcript.getByRole("paragraph").filter({ hasText: "Summarize the results." })).toHaveCount(1);
    await expect(editor).toHaveValue("next draft");
    await expect(button(page, "Stop and send")).toBeEnabled();
    expect(actions).toEqual(["session/stop_and_send"]);
  });
}

for (const [action, method] of [
  ["Queue", "session/queue_follow_up"],
  ["Stop and send", "session/stop_and_send"],
])
  test(`restores ${action} when the request reaches the session after its turn ends`, async ({ page, oxd }) => {
    await page.goto("/#b");
    const editor = message(page);
    const gate = Promise.withResolvers<void>();
    await page.route("**/rpc?*", async (route) => {
      if (route.request().postDataJSON().method === method) await gate.promise;
      await route.continue();
    });
    await editor.fill("Later");
    await page.getByLabel("Image files").setInputFiles(imageFile("png"));
    await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
    await button(page, action).click();
    await expect(editor).toHaveValue("");
    await editor.fill("Next");
    await oxd.notify("session/update", { session_id: "b", type: "state", state: "idle" });
    gate.resolve();
    await expect(page.getByRole("alert")).toHaveText("session is not working");
    await expect(editor).toHaveValue("Later\nNext");
    await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
    await expect(button(page, "Queue")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Queued for later" })).toHaveCount(0);
    if (phone()) return;
    const send = sent(page, "session/send");
    await editor.press("Alt+Enter");
    expect((await send).postDataJSON().params).toMatchObject({ session_id: "b", text: "Later\nNext" });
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
  await page.getByLabel("Image files").setInputFiles(imageFile("png"));
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  const request = sent(page, "session/send");
  await send.click();
  await request;
  await expect(editor).toHaveValue("");
  await editor.fill("next");
  await pasteImage(editor);
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  await expect(send).toBeDisabled();
  gate.resolve();
  await expect(page.getByRole("alert")).toHaveText("the stand-in oxd runs no harness");
  await expect(editor).toHaveValue("first\nnext");
  gate = Promise.withResolvers<void>();
  const retry = sent(page, "session/send");
  await send.click();
  expect((await retry).postDataJSON().params.images).toEqual([png, gif]);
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
    const approval = page.getByRole("form", { name: name === "approval" ? "Permission request" : "Question form" });
    const attachments = page.getByRole("region", { name: "Attachments" });
    await page.getByLabel("Image files").setInputFiles(imageFile("png"));
    await expect(attachments.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
    await expect(approval).toBeVisible();
    await attachments.getByRole("button", { name: "Remove Image 1" }).click();
    await expect(attachments).toHaveCount(0);
    await expect(approval).toBeVisible();
    await editor.fill("after this turn");
    await button(page, "Queue").click();
    const later = page.getByRole("region", { name: "Queued for later" });
    await expect(later.getByRole("button", { name: "after this turn" })).toBeVisible();
    await expect(approval).toBeVisible();
    await editor.fill("first queued");
    await button(page, "Send").click();
    await expect(page.getByRole("group", { name: "Queued input" })).toHaveText("first queued");
    await editor.fill("second queued");
    await button(page, "Send").click();
    await expect(page.getByRole("alert")).toHaveText("session is busy");
    await expect(editor).toHaveValue("second queued");
    const actions: string[] = [];
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        ["session/approve", "session/interrupt", "session/stop_and_send"].includes(r.postDataJSON().method)
      )
        actions.push(r.postDataJSON().method);
    });
    await button(page, "Stop and send").click();
    await expect(approval).toHaveCount(0);
    await expect(later).toHaveCount(0);
    await expect(button(page, "Queue")).toHaveCount(0);
    await expect(editor).toHaveValue("");
    await expect(page.getByRole("group", { name: "Queued input" })).toHaveText("second queued");
    expect(actions).toEqual(["session/stop_and_send"]);
  });
}

test("keeps drafts across selection and reload, and removes accepted text", async ({ page }) => {
  const editor = message(page);
  await page.goto("/");
  await button(page, "Alpha").click();
  await editor.fill("alpha draft");
  await page.getByLabel("Image files").setInputFiles([imageFile("gif"), imageFile("png")]);
  await expect(page.getByRole("img", { name: "Image 2 of 2" })).toBeVisible();
  await button(page, "Remove Image 1").click();
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  if (phone()) await button(page, "Back").click();
  await button(page, "Beta").click();
  await expect(editor).toHaveValue("");
  await editor.fill("beta draft");
  if (phone()) await button(page, "Back").click();
  await button(page, "Alpha").click();
  await expect(editor).toHaveValue("alpha draft");
  await page.reload();
  await expect(editor).toHaveValue("alpha draft");
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  await button(page, "Send").click();
  await expect(button(page, "Stop")).toBeEnabled();
  await editor.fill("next draft");
  await expect(button(page, "Send")).toBeEnabled();
  await page.reload();
  await expect(editor).toHaveValue("next draft");
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Queued input" }).getByRole("img", { name: "Attached image 1" }),
  ).toBeVisible();
});

test("pastes images into a working session without replacing typed text and sends just the images", async ({
  page,
}, info) => {
  await page.goto("/#b");
  const input = page.getByLabel("Image files");
  const edit = message(page);
  await expect(button(page, "Stop")).toBeEnabled();
  await edit.fill("keep");
  await edit.press("ControlOrMeta+a");
  await pasteImage(edit);
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  await expect(edit).toHaveValue("keep");
  await edit.fill("");
  await input.setInputFiles(imageFile("png"));
  await input.setInputFiles(imageFile("png"));
  await expect(page.getByRole("img", { name: "Image 3 of 3" })).toBeVisible();
  await button(page, "Remove Image 2").click();
  await expect(page.getByRole("img", { name: "Image 2 of 2" })).toBeVisible();
  await input.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  await expect(page.getByRole("alert")).toHaveText(/Attach PNG/);
  await expect(page.getByRole("img", { name: "Image 2 of 2" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("working-attachments.png") });
  const request = sent(page, "session/send");
  await button(page, "Send").click();
  expect((await request).postDataJSON().params).toEqual({ session_id: "b", text: "", images: [gif, png] });
  await expect(
    page.getByRole("group", { name: "Queued input" }).getByRole("img", { name: "Attached image 2" }),
  ).toBeVisible();
});

test("offers Unarchive instead of editing an archived session", async ({ page }, info) => {
  await page.goto("/#d");
  await expect(message(page)).toBeDisabled();
  await expect(button(page, "Attach Images")).toBeDisabled();
  await expect(button(page, "Send")).toBeDisabled();
  await expect(button(page, "Unarchive")).toBeDisabled();
  if (phone()) await button(page, "Back").click();
  await page.getByRole("radio", { name: "Archived" }).check();
  await button(page, "Archived notes").click();
  await expect(button(page, "Unarchive")).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Model:/ })).toBeDisabled();
  await expect(page.getByRole("group", { name: "Session Status" })).toHaveCount(0);
  await expect(button(page, "Send")).not.toHaveAccessibleDescription(/tokens used$/);
  await page.screenshot({ path: info.outputPath("archived.png") });
  const request = sent(page, "session/unarchive");
  await button(page, "Unarchive").click();
  expect((await request).postDataJSON().params).toEqual({ session_id: "c" });
  await expect(message(page)).toBeEditable();
  await expect(page.getByRole("button", { name: /^Model:/ })).toBeEnabled();
  await expect(button(page, "Send")).toHaveAccessibleDescription("10% of 1,000 tokens used");
});
