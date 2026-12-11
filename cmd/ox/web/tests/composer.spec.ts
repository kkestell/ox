import { readFileSync } from "node:fs";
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
const sendMenu = (page: Page) => page.getByRole("menu", { name: "Send menu" });
const menuAction = async (page: Page, label: string) => {
  await button(page, "Queue").click({ button: "right" });
  await sendMenu(page)
    .getByRole("menuitem", { name: new RegExp(label) })
    .click();
};
const steerNow = async (page: Page) => {
  if (phone()) await menuAction(page, "Steer now");
  else await message(page).press("Meta+Enter");
};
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
];
test.use({
  colorScheme: "dark",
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
  await expect(editor).toHaveAttribute(
    "placeholder",
    phone() ? "Write to the agent" : "Write to the agent · / for commands",
  );
  await page.screenshot({ path: info.outputPath("idle.png") });
  await editor.press("Enter");
  await expect(send).toBeDisabled();
  await editor.fill("  first");
  await editor.press(phone() ? "Enter" : "Shift+Enter");
  await page.keyboard.insertText("second  ");
  await expect(editor).toHaveValue("  first\nsecond  ");
  await expect(send).toBeEnabled();
  await page.screenshot({ path: info.outputPath("typed.png") });
  await editor.fill(`${"long wrapped text ".repeat(30)}\n${"another line\n".repeat(80)}`);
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
});

test("queues separate turns and edits only until handoff", async ({ page, oxd }, info) => {
  await page.goto("/#b");
  const editor = message(page),
    region = page.getByRole("region", { name: "Queued for later" }),
    edit = phone() ? editor : region.getByRole("textbox", { name: "Follow-up text" });
  const attachments = page.getByRole("region", { name: "Attachments" });
  const draftImage = attachments.getByRole("img", { name: "Image 1 of 1" });
  const cancel = button(page, "Cancel");
  const rows = region.getByRole("listitem");
  const editRow = (number: number) =>
    region.getByRole("button", { name: new RegExp(`^Edit queued message ${number}\\b`) });
  const removeRow = (number: number) =>
    region.getByRole("button", { name: `Remove queued message ${number}`, exact: true });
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
    if (shortcut && !phone()) await editor.press("Enter");
    else await button(page, "Queue").click();
    expect((await request).postDataJSON().params).toEqual({
      session_id: "b",
      text,
      ...(images && { images: [png, gif] }),
    });
    await expect(editor).toHaveValue("");
    await expect(editor).toBeFocused();
  };
  await enqueue("Run the integration tests.");
  await enqueue("Compare the screenshots.", true, true);
  const heading = `Queued · 2${phone() ? "" : " · each sends as its own turn when this one ends"}`;
  await expect(region.getByText(heading, { exact: true })).toBeVisible();
  await expect(rows).toHaveText(["1Run the integration tests.", "2Compare the screenshots.2"]);
  await expect(region.getByRole("img", { name: "2 images" })).toBeVisible();
  await editor.fill("Check the caller first.");
  await page.screenshot({ path: info.outputPath("queue.png") });
  if (phone()) {
    await page.getByLabel("Image files").setInputFiles(imageFile("png"));
    await expect(draftImage).toBeVisible();
    await editRow(1).tap();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("Run the integration tests.");
    await expect(attachments).toHaveCount(0);
    await expect(page.getByText("Editing queued message 1", { exact: true })).toBeVisible();
    await expect(rows.filter({ hasText: "Run the integration tests." })).toContainText("Editing");
    await expect(button(page, "Save")).toBeDisabled();
  } else await editRow(1).click();
  await edit.fill("Run the integration tests on both platforms.");
  await page.screenshot({ path: info.outputPath("queue-editing.png") });
  await cancel.click();
  await expect(editRow(1)).toBeFocused();
  await expect(editor).toHaveValue("Check the caller first.");
  if (phone()) {
    await expect(draftImage).toBeVisible();
    await button(page, "Remove Image 1").click();
    expect(actions).not.toContain("session/edit_follow_up");
  }
  await enqueue("Third");
  await enqueue("Fourth");
  const toggle = region.getByRole("button", { name: /^Queued · 4/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("queue-collapsed.png") });
  await editor.press("ArrowUp");
  await expect(edit).toBeFocused();
  await expect(edit).toHaveValue("Fourth");
  await expect(rows).toHaveCount(4);
  await edit.fill("discard edit");
  if (phone()) await cancel.tap();
  else await edit.press("Escape");
  await expect(editor).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(button(page, "Stop")).toBeEnabled();
  await page.keyboard.press("ArrowUp");
  await expect(edit).toBeFocused();
  await expect(edit).toHaveValue("Fourth");
  await edit.fill("Fourth, edited");
  await button(page, "Save").click();
  await expect(editor).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(rows).toHaveCount(4);
  await expect(region.getByText("Fourth, edited", { exact: true })).toBeVisible();
  await removeRow(4).click();
  await expect(rows).toHaveCount(3);
  await editor.fill("one\ntwo");
  await editor.press("ArrowUp");
  await page.keyboard.insertText("!");
  await expect(editor).toHaveValue(/^[^\n]*![^\n]*\ntwo$/);
  await editor.fill("Correction");
  await page.reload();
  await expect(editor).toHaveValue("Correction");
  await expect(rows).toHaveText(["1Run the integration tests.", "2Compare the screenshots.2", "3Third"]);
  const other = await page.context().newPage();
  await other.goto(`${oxd.url}/#b`);
  await expect(other.getByText("Third", { exact: true })).toBeVisible();
  await page.bringToFront();
  if (phone()) {
    await page.getByLabel("Image files").setInputFiles(imageFile("png"));
    await expect(draftImage).toBeVisible();
    await editRow(2).tap();
    await expect(editor).toHaveValue("Compare the screenshots.");
    await expect(attachments.getByRole("img", { name: "Attachment 2 of 2" })).toBeVisible();
  } else await editRow(2).press("Enter");
  await expect(edit).toBeFocused();
  await edit.fill("Edited");
  await edit.press(phone() ? "Enter" : "Shift+Enter");
  await page.keyboard.insertText("later");
  await attachments.getByRole("button", { name: "View Attachment 1 of 2" }).click();
  const preview = page.getByRole("dialog", { name: "Attachment 1 of 2" });
  await expect(preview.getByRole("img", { name: "Attachment 1 of 2" })).toBeVisible();
  await page.keyboard.down("Escape");
  await expect(preview).toHaveCount(0);
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(edit).toHaveValue("Edited\nlater");
  await attachments.getByRole("button", { name: "Remove Image 1" }).click();
  const large = Buffer.alloc(10 << 20);
  Buffer.from(gif, "base64").copy(large);
  const editFiles = (phone() ? page : region).getByLabel("Image files");
  await editFiles.setInputFiles({ name: "extra.gif", mimeType: "image/gif", buffer: large });
  await expect(attachments.getByText("10 MB · max 10 MB total")).toBeVisible();
  await pasteImage(edit);
  await expect(attachments.getByRole("img")).toHaveCount(2);
  const save = sent(page, "session/edit_follow_up");
  if (phone()) await button(page, "Save").tap();
  else await edit.press("Enter");
  expect((await save).postDataJSON().params).toEqual({
    session_id: "b",
    message_id: "accepted-2",
    text: "Edited\nlater",
    remove_image_ids: ["image-2-0"],
    images: [gif],
  });
  await expect(editor).toHaveValue("Correction");
  await expect(editRow(2)).toBeFocused();
  if (phone()) await expect(draftImage).toBeVisible();
  await expect(other.getByText("Edited later", { exact: true })).toBeVisible();
  await other.close();
  await page.bringToFront();
  await editRow(1).click();
  await edit.fill("Unsent edit to First");
  const remove = sent(page, "session/remove_follow_up");
  await removeRow(3).click();
  expect((await remove).postDataJSON().params).toEqual({ session_id: "b", message_id: "accepted-3" });
  await expect(rows).toHaveCount(2);
  await expect(edit).toHaveValue("Unsent edit to First");
  await cancel.click();

  const steer = sent(page, "session/send");
  await steerNow(page);
  expect((await steer).postDataJSON().params).toEqual({
    session_id: "b",
    text: "Correction",
    ...(phone() && { images: [png] }),
  });
  await expect(page.getByRole("group", { name: "Queued input" })).toHaveText("Correction");
  await expect(rows).toHaveCount(2);
  await oxd.notify("session/follow_ups", {
    session_id: "b",
    follow_ups: [{ message_id: "accepted-2", text: "Edited\nlater" }],
  });
  await expect(rows).toHaveCount(1);
  await oxd.notify("session/update", {
    session_id: "b",
    type: "prompt",
    message_id: "accepted-1",
    text: "Run the integration tests.",
  });
  await editRow(1).click();
  await edit.fill("Too late");
  await oxd.notify("session/follow_ups", { session_id: "b", follow_ups: [] });
  await expect(region).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveText("Follow-up is no longer queued; edits weren't sent");
  expect(
    actions.filter((a) =>
      ["session/send", "session/interrupt", "session/approve", "session/edit_follow_up"].includes(a),
    ),
  ).toEqual(["session/edit_follow_up", "session/edit_follow_up", "session/send"]);
});

test("queues by default, steers now, or stops and sends a working draft", async ({ page, oxd }, info) => {
  await page.goto("/#b");
  const editor = message(page),
    queue = button(page, "Queue"),
    stop = button(page, "Stop"),
    menu = sendMenu(page);
  await expect(stop).toBeEnabled();
  await expect(queue).toHaveCount(0);
  await expect(button(page, "Send")).toHaveCount(0);
  await expect(editor).toHaveAttribute(
    "placeholder",
    phone() ? "Queue a follow-up" : "Queue a follow-up · ⌘↵ steers now",
  );
  await page.screenshot({ path: info.outputPath("working-empty.png") });
  await editor.fill("Run the tests");
  if (phone()) {
    await editor.press("Enter");
    await page.keyboard.insertText("after this turn");
  }
  const queued = sent(page, "session/queue_follow_up");
  if (phone()) await queue.click();
  else await editor.press("Enter");
  expect((await queued).postDataJSON().params.text).toBe(phone() ? "Run the tests\nafter this turn" : "Run the tests");
  await expect(editor).toHaveValue("");
  await editor.fill("Check the caller first.");
  await page.getByLabel("Image files").setInputFiles("public/icon.png");
  await expect(editor).toBeInViewport();
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  await expect(queue).toBeEnabled();
  await expect(stop).toBeEnabled();
  await page.screenshot({ path: info.outputPath("working-typed.png") });
  if (phone()) {
    const rect = (await queue.boundingBox())!;
    const touch = {
      pointerType: "touch",
      isPrimary: true,
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
    };
    await queue.dispatchEvent("pointerdown", touch);
    await expect(menu).toBeVisible();
    await queue.dispatchEvent("pointerup", touch);
    await queue.dispatchEvent("click");
  } else await button(page, "Send menu").click();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Queue for after this turn↵",
    "Steer now⌘↵",
    "Stop and send⌘⇧↵",
  ]);
  await page.screenshot({ path: info.outputPath("send-menu.png") });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(stop).toBeEnabled();
  const interrupt = sent(page, "session/interrupt");
  await page.keyboard.press("Escape");
  await interrupt;
  await expect(stop).toHaveCount(0);
  await expect(editor).toHaveValue("Check the caller first.");
  await button(page, "Send").click();
  await expect(page.getByRole("group", { name: "Queued input" })).toContainText("Check the caller first.");
  await oxd.notify("session/update", {
    session_id: "b",
    type: "prompt",
    message_id: "accepted-2",
    text: "Check the caller first.",
  });
  await expect(page.getByRole("group", { name: "Queued input" })).toHaveCount(0);
  await editor.fill("Steer me");
  const steer = sent(page, "session/send");
  await steerNow(page);
  expect((await steer).postDataJSON().params.text).toBe("Steer me");
  await expect(page.getByRole("group", { name: "Queued input" })).toHaveText("Steer me");
  await editor.fill("Do this instead");
  const replace = sent(page, "session/stop_and_send");
  if (phone()) await menuAction(page, "Stop and send");
  else await editor.press("Meta+Shift+Enter");
  expect((await replace).postDataJSON().params.text).toBe("Do this instead");
  await expect(editor).toHaveValue("");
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
    await expect(later.getByRole("listitem")).toHaveCount(2);
    await editor.fill("Stop the check.");
    await editor.press(phone() ? "Enter" : "Shift+Enter");
    await page.keyboard.insertText("Summarize the results.");
    const text = "Stop the check.\nSummarize the results.";
    await expect(button(page, "Stop")).toBeEnabled();
    await expect(button(page, "Queue")).toBeEnabled();
    if (ending === "take") await page.screenshot({ path: info.outputPath("replacement-draft.png") });
    const request = sent(page, "session/stop_and_send");
    await menuAction(page, "Stop and send");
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
    await expect(page.getByRole("region", { name: "Shell processes" })).toHaveCount(0);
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
    await expect(button(page, "Queue")).toBeEnabled();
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
    await menuAction(page, action === "Queue" ? "Queue for after this turn" : action);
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
    await editor.press("Enter");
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
  await editor.focus();
  const blurs = await editor.evaluateHandle((box) => {
    const events: string[] = [];
    box.addEventListener("blur", (event) => events.push(event.type), { once: true });
    return events;
  });
  const request = sent(page, "session/send");
  await send.click();
  await expect(editor).toBeFocused();
  expect(await blurs.jsonValue()).toEqual([]);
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

for (const [name, request] of [
  ["permission", { tool_name: "Read", input: { file_path: "/notes" } }],
  [
    "question",
    {
      tool_name: "AskUserQuestion",
      input: { questions: [{ question: "Which notes?", options: [{ label: "Field notes" }] }] },
    },
  ],
] as const) {
  test(`keeps the draft while a ${name} request waits and returns it after`, async ({ page, oxd }) => {
    await page.goto("/#h");
    const editor = message(page);
    await editor.fill("after this turn");
    await page.getByLabel("Image files").setInputFiles(imageFile("png"));
    const image = page.getByRole("img", { name: "Image 1 of 1" });
    await expect(image).toBeVisible();
    await editor.focus();
    await expect(editor).toBeFocused();
    await oxd.notify("session/update", { session_id: "h", type: "approval", request_id: "req", request });
    const card = page.getByRole("form", { name: name === "permission" ? "Permission request" : "Question form" });
    await expect(card).toBeVisible();
    await expect(editor).toHaveCount(0);
    await expect(image).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Queued for later" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Permission Mode:/ })).toBeVisible();
    if (name === "permission") {
      await expect(card).toBeFocused();
      const edit = page.getByRole("button", { name: /^Edit queued message 1\b/ });
      if (phone()) await expect(edit).toBeDisabled();
      else await expect(edit).toBeEnabled();
      const remove = button(page, "Remove queued message 1");
      await expect(remove).toBeEnabled();
      await remove.click();
      await expect(page.getByText("later one", { exact: true })).toHaveCount(0);
      await expect(card).toBeVisible();
      const stop = sent(page, "session/interrupt");
      await page.keyboard.press("Escape");
      await stop;
    } else await button(page, "Decline").click();
    await expect(card).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("after this turn");
    await expect(image).toBeVisible();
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
  await expect(button(page, "Queue")).toBeEnabled();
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
  await expect(page.getByText(".png · images only")).toBeVisible();
  await expect(page.getByRole("img", { name: "Image 2 of 2" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("working-attachments.png") });
  const request = sent(page, "session/send");
  await steerNow(page);
  expect((await request).postDataJSON().params).toEqual({ session_id: "b", text: "", images: [gif, png] });
  await expect(page.getByText(".png · images only")).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Queued input" }).getByRole("img", { name: "Attached image 2" }),
  ).toBeVisible();
});

test("drops a mixed batch, previews its image, and keeps rejections only until dismissal or reload", async ({
  page,
}, info) => {
  await page.goto("/#b");
  const editor = message(page);
  await expect(editor).toBeEditable();
  await page
    .getByLabel("Image files")
    .setInputFiles({ name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) });
  await expect(page.getByText(".txt · images only")).toBeVisible();
  await expect(button(page, "Queue")).toHaveCount(0);
  await button(page, "Dismiss empty.txt").click();
  await expect(page.getByRole("region", { name: "Attachments" })).toHaveCount(0);
  const dataTransfer = await page.evaluateHandle((base64) => {
    const data = new DataTransfer();
    data.items.add(new File(["%PDF"], "notes.pdf"));
    data.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], "icon.png"));
    data.items.add(new File([new Uint8Array(14 << 20)], "large.png"));
    return data;
  }, readFileSync("public/icon.png").toString("base64"));
  const drop = page.getByText("Drop images to attach");
  await editor.dispatchEvent("dragover", { dataTransfer });
  await expect(drop).toBeVisible();
  await page.screenshot({ path: info.outputPath("drop-target.png") });
  await editor.dispatchEvent("dragleave", { dataTransfer });
  await expect(drop).toHaveCount(0);
  await editor.dispatchEvent("dragover", { dataTransfer });
  await editor.dispatchEvent("drop", { dataTransfer });
  await expect(drop).toHaveCount(0);
  const image = button(page, "View Image 1 of 1");
  await expect(image).toBeEnabled();
  await expect(page.getByText(".pdf · images only")).toBeVisible();
  await expect(page.getByText("14 MB · max 10 MB total")).toBeVisible();
  await page.screenshot({ path: info.outputPath("images.png") });
  await button(page, "Dismiss notes.pdf").click();
  await expect(page.getByText("notes.pdf")).toHaveCount(0);
  await page.reload();
  await expect(image).toBeEnabled();
  await expect(page.getByText("large.png")).toHaveCount(0);
  if (phone()) await image.tap();
  else await image.press("Enter");
  const preview = page.getByRole("dialog", { name: "Image 1 of 1" });
  await expect(preview.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("image-view.png") });
  const overImage = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["%PDF"], "hidden.pdf"));
    return data;
  });
  const surface = preview.getByRole("img", { name: "Image 1 of 1" });
  await surface.dispatchEvent("dragover", { dataTransfer: overImage });
  await expect(drop).toHaveCount(0);
  await surface.dispatchEvent("drop", { dataTransfer: overImage });
  if (phone()) {
    await preview.getByRole("button", { name: "Close image" }).tap();
    await image.tap();
  }
  await page.keyboard.down("Escape");
  await expect(preview).toHaveCount(0);
  await expect(image).toBeFocused();
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(button(page, "Dismiss hidden.pdf")).toHaveCount(0);
  await expect(button(page, "Queue")).toBeEnabled();
  const interrupt = sent(page, "session/interrupt");
  await page.keyboard.press("Escape");
  expect((await interrupt).postDataJSON().params).toEqual({ session_id: "b" });
});

test("queues file batches and budgets them against current retained images", async ({ page, oxd }) => {
  await page.route("**/images/h/*", (route) =>
    route.fulfill({ contentType: "image/png", body: imageFile("png").buffer }),
  );
  await page.goto("/#h");
  const open = page.getByRole("button", { name: /^Edit queued message 1/ });
  await expect(open).toBeEnabled();
  const notify = (images: string[]) =>
    oxd.notify("session/follow_ups", { session_id: "h", follow_ups: [{ message_id: "a", text: "later one", images }] });
  await notify(["retained"]);
  await expect(page.getByRole("img", { name: "1 image", exact: true })).toBeVisible();
  await open.click();
  const edit = phone() ? message(page) : page.getByRole("textbox", { name: "Follow-up text" });
  const files = (phone() ? page : page.getByRole("group", { name: "Edit follow-up" })).getByLabel("Image files");
  const gate = await page.evaluateHandle(() => {
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      if (String(args[0]).endsWith("/images/h/retained")) {
        started.resolve();
        await held.promise;
      }
      return fetch(...args);
    };
    return { started: started.promise, release: held.resolve };
  });
  const exact = Buffer.alloc(10 << 20);
  imageFile("png").buffer.copy(exact);
  await files.setInputFiles([
    { name: "bad.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") },
    { ...imageFile("png"), buffer: exact },
  ]);
  await gate.evaluate((g) => g.started);
  await pasteImage(edit);
  await button(page, "Remove Image 1").click();
  await gate.evaluate((g) => g.release());
  const tiles = page.getByRole("region", { name: "Attachments" });
  await expect
    .poll(() => tiles.getByRole("button").evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label"))))
    .toEqual(["Dismiss bad.pdf", "View Image 1 of 1", "Remove Image 1", "Dismiss paste.gif"]);
  await expect(tiles.getByRole("status")).toHaveText(["bad.pdf.pdf · images only", /paste.gif.*max 10 MB total/]);
  const save = button(page, "Save");
  await expect(save).toBeEnabled();
  await notify(["retained", "remote"]);
  await expect(page.getByRole("alert")).toHaveText("Images are larger than 10 MiB.");
  await expect(save).toBeDisabled();
  if (!phone()) await edit.press("Enter");
  await expect(edit).toHaveValue("later one");
  await button(page, "Remove Image 1").click();
  await expect(save).toBeEnabled();
});

test("discarded queue edits never publish a late batch into the same reopened row", async ({ page, oxd }) => {
  await page.goto("/#h");
  const open = page.getByRole("button", { name: /^Edit queued message 1/ });
  const edit = phone() ? message(page) : page.getByRole("textbox", { name: "Follow-up text" });
  const save = button(page, "Save");
  await open.click();
  for (const end of ["cancel", "handoff"]) {
    const gate = await page.evaluateHandle(() => {
      const started = Promise.withResolvers<void>(),
        held = Promise.withResolvers<void>();
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function () {
        File.prototype.arrayBuffer = read;
        started.resolve();
        await held.promise;
        return read.call(this);
      };
      return { started: started.promise, release: held.resolve };
    });
    await pasteImage(edit);
    await gate.evaluate((g) => g.started);
    await pasteImage(edit);
    if (end === "cancel") await button(page, "Cancel").click();
    else {
      await oxd.notify("session/follow_ups", { session_id: "h", follow_ups: [] });
      await expect(page.getByRole("alert")).toHaveText("Follow-up is no longer queued; edits weren't sent");
      await oxd.notify("session/follow_ups", { session_id: "h", follow_ups: [{ message_id: "a", text: "reopened" }] });
    }
    await open.click();
    await gate.evaluate((g) => g.release());
    await pasteImage(edit);
    await expect(button(page, "View Image 1 of 1")).toBeVisible();
    await button(page, "Remove Image 1").click();
    await expect(save).toBeDisabled();
  }
});

test("offers Unarchive instead of editing an archived session", async ({ page }, info) => {
  await page.goto("/#d");
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expect(message(page)).toHaveCount(0);
  await expect(button(page, "Attach Images")).toHaveCount(0);
  await expect(button(page, "Send")).toHaveCount(0);
  await expect(button(page, "Unarchive")).toBeDisabled();
  if (phone()) await button(page, "Back").click();
  await page.getByRole("radio", { name: "Archived" }).check();
  await button(page, "Archived notes").click();
  await expect(button(page, "Unarchive")).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Model:|^Permission Mode:/ })).toHaveCount(0);
  await expect(button(page, "Context and usage")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("archived.png") });
  const request = sent(page, "session/unarchive");
  await button(page, "Unarchive").click();
  expect((await request).postDataJSON().params).toEqual({ session_id: "c" });
  await expect(message(page)).toBeEditable();
  await expect(page.getByRole("button", { name: /^Model:/ })).toBeEnabled();
  await expect(button(page, "Context and usage")).toHaveText("10%");
});
