import { expect, test } from "./oxd.ts";

test.use({
  scene: {
    workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Field notes", state: "running", ago: 1 }] }],
    histories: {
      Aa1: [
        { type: "prompt", text: "Read *carefully*.\nKeep both lines.\n\n![A diagram](photo.png)" },
        { type: "text", text: "## First block\n\nSecond block is **still" },
      ],
    },
  },
});

test("streams selectable Markdown across blocks and keeps the prompt's line break", async ({ page, oxd }) => {
  await page.goto("/#Aa1");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript.getByRole("emphasis")).toHaveText("carefully");
  const prompt = transcript.getByRole("paragraph").filter({ hasText: "Keep both lines." });
  // biome-ignore lint/performance/useDomNodeTextContent: the rendered line break is the behavior under test.
  await expect.poll(() => prompt.innerText()).toBe("Read carefully.\nKeep both lines.");
  await expect(transcript.getByText("A diagram", { exact: true })).toBeVisible();
  await expect(transcript.getByRole("img")).toHaveCount(0);
  const first = transcript.getByRole("heading", { name: "First block" });
  await expect(first).toBeVisible();
  await expect(transcript.getByText("Second block is **still")).toBeVisible();
  await oxd.notify("session/update", {
    session_id: "Aa1",
    message_id: "msg-0",
    type: "text_delta",
    text: " arriving**.",
  });
  await expect(transcript.getByRole("strong")).toHaveText("still arriving");
  await oxd.notify("session/update", {
    session_id: "Aa1",
    message_id: "msg-0",
    type: "text_delta",
    text: "\n\n```typescript\nconst count = 2;\n",
  });
  const code = transcript.getByRole("code");
  await expect(code).toBeVisible();
  await expect(code).toHaveText(/^const count = 2;\n$/);
  await oxd.notify("session/update", {
    session_id: "Aa1",
    message_id: "msg-0",
    type: "text_delta",
    text: "return count + 1;\n```",
  });
  await expect(code).toHaveText(/^const count = 2;\nreturn count \+ 1;\n$/);
  const second = transcript.getByRole("paragraph").filter({ hasText: "Second block is still arriving." });
  const start = (await first.boundingBox())!;
  const end = (await second.boundingBox())!;
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toMatch(/First block\s+Second block is still arriving\./);
});

test("reasoning opens independently, survives finishing, and holds its place", async ({ page, oxd }, info) => {
  const phone = info.project.name === "phone";
  const original = page.viewportSize()!;
  await page.goto("/#Aa1");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript.getByRole("heading", { name: "First block" })).toBeVisible();
  const reason = (message_id: string, text: string) =>
    oxd.notify("session/update", { session_id: "Aa1", type: "reasoning_delta", message_id, text });
  const reasoning = (summary: string) => transcript.getByRole("article", { name: summary, exact: true });
  const button = (summary: string) => reasoning(summary).getByRole("button", { name: "Reasoning" });
  await reason("short", "A short thought.\n  ");
  await expect(reasoning("A short thought.").getByText("A short thought.")).toBeVisible();
  await expect(button("A short thought.")).toHaveCount(0);

  const summary = "[Continuing link]";
  await reason("next", summary);
  await expect(reasoning(summary).getByText(summary, { exact: true })).toBeVisible();
  await expect(button(summary)).toHaveCount(0);
  await reason("next", "\n\n[Continuing link]: https://example.com/\n\nExpanded detail.");
  const toggle = button(summary);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(reasoning(summary).getByText("Expanded detail.")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("reasoning-closed.png") });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(reasoning(summary).getByRole("link", { name: "Continuing link" })).toHaveAttribute(
    "href",
    "https://example.com/",
  );
  await expect(reasoning(summary).getByText(summary, { exact: true })).toHaveCount(0);
  await expect(reasoning(summary).getByText("Expanded detail.")).toBeVisible();
  await page.screenshot({ path: info.outputPath("reasoning-open.png") });
  await reason("next", "\n\nMore arriving.");
  await expect(reasoning(summary).getByText("More arriving.")).toBeVisible();
  await oxd.notify("session/update", { session_id: "Aa1", type: "text_delta", text: "A reply follows." });
  await expect(transcript.getByText("A reply follows.")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(reasoning(summary).getByText("More arriving.")).toBeVisible();
  await toggle.click();
  await expect(reasoning(summary).getByText("More arriving.")).toHaveCount(0);

  await page.setViewportSize({ ...original, width: phone ? 660 : 1440 });
  const wide = "a".repeat(phone ? 50 : 85);
  await reason("wide", wide);
  await expect(reasoning(wide).getByText(wide, { exact: true })).toBeVisible();
  await expect(button(wide)).toHaveCount(0);
  await page.setViewportSize({ ...original, width: phone ? 402 : 760 });
  await expect(button(wide)).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ ...original, width: phone ? 660 : 1440 });
  await expect(button(wide)).toHaveCount(0);
  await page.setViewportSize(original);

  const paragraphs = (label: string) => Array.from({ length: 50 }, (_, i) => `${label} ${i + 1}.`).join("\n\n");
  await oxd.notify("session/update", { session_id: "Aa1", type: "text_delta", text: paragraphs("Before") });
  await reason("long", `Long thought\n\n${paragraphs("Inside")}`);
  await oxd.notify("session/update", { session_id: "Aa1", type: "text_delta", text: paragraphs("After") });
  await expect(transcript.getByText("After 50.")).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const long = button("Long thought");
  await long.scrollIntoViewIfNeeded();
  const box = (await long.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(point.x, point.y);
  await expect(long).toHaveAttribute("aria-expanded", "true");
  await expect(reasoning("Long thought").getByText("Inside 50.")).toBeVisible();
  await expect
    .poll(() => long.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point))
    .toBe(true);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await long.click();
  await expect(reasoning("Long thought").getByText("Inside 50.")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test.describe("tools", () => {
  const command = "printf '<literal>  command'\n  pwd\n";
  const output = `  <strong>literal</strong>\n${"abc ".repeat(48)}very-last-suffix\n`;
  test.use({
    scene: {
      workspaces: [
        { name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Tools", state: "requires_action", ago: 1 }] },
      ],
      histories: { Aa1: [{ type: "call", tool: "Read", input: { file_path: "notes.md" }, result: "not displayed" }] },
      approvals: { Aa1: { tool: "Bash", input: { command, description: "Inspect command" } } },
    },
  });
  test("keeps a call in one row through approval, output and stopping", async ({ page, oxd }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const read = transcript.getByRole("article", { name: "Read: notes.md" });
    await expect(read.getByText("Read", { exact: true })).toBeVisible();
    await expect(read.getByText("notes.md")).toBeVisible();
    await expect(read.getByRole("img", { name: "done" })).toBeVisible();
    await expect(read.getByRole("button")).toHaveCount(0);
    const shell = transcript.getByRole("article", { name: "Bash: Inspect command" });
    const toggle = shell.getByRole("button");
    await expect(shell.getByText("Bash", { exact: true })).toBeVisible();
    await expect(shell.getByRole("img", { name: "waiting" })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const selectionStart = (await shell.getByText("Inspect command").boundingBox())!;
    const selectionEnd = (await read.getByText("Read", { exact: true }).boundingBox())!;
    await page.mouse.move(selectionEnd.x + 1, selectionEnd.y + selectionEnd.height / 2);
    await page.mouse.down();
    await page.mouse.move(selectionStart.x + selectionStart.width - 1, selectionStart.y + selectionStart.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toMatch(/Read.*notes\.md\s+Bash.*Inspect command/s);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    if (info.project.name === "desktop") {
      await read.getByText("Read", { exact: true }).click();
      const box = selectionStart;
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim())).toBe("Inspect command");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
    }
    await page.screenshot({ path: info.outputPath("tools-waiting.png") });
    const notify = (params: Record<string, unknown>) => oxd.notify("session/update", { session_id: "Aa1", ...params });
    await notify({ type: "approval_answered", request_id: "req-Aa1" });
    await expect(shell.getByRole("img", { name: "running" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("tools-running.png") });
    await shell.getByText("Inspect command").click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(shell.getByText(command)).toBeVisible();
    await expect(shell.getByRole("region", { name: "Command output" })).toHaveCount(0);
    await notify({ type: "tool_result", tool_use_id: "toolu_wait", result: { text: output, is_error: true } });
    await expect(shell.getByRole("img", { name: "failed" })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(shell).toHaveCount(1);
    const region = shell.getByRole("region", { name: "Command output" });
    await expect.poll(() => region.textContent()).toBe(output);
    await expect(region.getByRole("strong")).toHaveCount(0);
    await notify({ type: "tool_use", tool_use_id: "later", tool_name: "Edit", input: { path: "notes.md" } });
    const edit = transcript.getByRole("article", { name: "Edit: notes.md" });
    await expect(edit.getByRole("img", { name: "running" })).toBeVisible();
    await notify({ type: "result" });
    await expect(edit.getByRole("img", { name: "stopped" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("tools-open.png") });
    await region.focus();
    await expect(region).toBeFocused();
    // Mobile WebKit does not support Playwright mouse-wheel events. Use the focused region's keyboard scrolling.
    for (let i = 0; i < 32; i++) await page.keyboard.press("ArrowRight");
    await expect
      .poll(() =>
        region.evaluate((element) => {
          const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!;
          const end = text.textContent!.indexOf("very-last-suffix") + "very-last-suffix".length;
          const range = document.createRange();
          range.setStart(text, end - 1);
          range.setEnd(text, end);
          const rect = range.getBoundingClientRect();
          return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }),
      )
      .toBe(true);
    await page.screenshot({ path: info.outputPath("tools-scrolled.png") });
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(region).toHaveCount(0);
  });
});

test.describe("messages", () => {
  const wrapped = "A single source line that wraps naturally on narrow screens. ".repeat(3).trim();
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [
            { id: "Aa1", label: "Messages", state: "running", ago: 1 },
            { id: "Bb2", label: "Recipient", state: "idle", ago: 2 },
          ],
        },
      ],
      histories: {
        Aa1: [
          { type: "message", from: "parent-id", from_label: "Parent", text: wrapped },
          {
            type: "reports",
            reports: [
              {
                from: "child-id",
                from_label: "Child title",
                from_name: "worker",
                text: "\nReport summary\n\n- First item\n- Second item\n",
              },
              { from: "other-id", from_label: "Parent", from_name: "other", text: "Turn failed: Interrupted" },
            ],
          },
          {
            type: "call",
            tool: "mcp__ox__create_session",
            input: { title: "New child", message: "Hello child" },
            result: "accepted",
          },
        ],
      },
    },
  });
  test("shows recorded senders and changes only successful sends into messages", async ({ page, oxd }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const article = (name: string) => transcript.getByRole("article", { name, exact: true });
    const parent = article("From: Parent");
    await expect(parent.getByText(wrapped)).toBeVisible();
    await expect(parent.getByRole("button")).toHaveCount(0);
    const report = article("From: worker");
    const reportToggle = report.getByRole("button", { name: "From: worker" });
    await expect(report.getByText("Report summary")).toBeVisible();
    await expect(reportToggle).toHaveAttribute("aria-expanded", "false");
    await expect(report.getByRole("listitem")).toHaveCount(0);
    await expect(article("From: other").getByText("Turn failed: Interrupted")).toBeVisible();
    await expect(article("To: New child").getByText("Hello child")).toBeVisible();
    await page.screenshot({ path: info.outputPath("messages-closed.png") });
    await reportToggle.click();
    await expect(reportToggle).toHaveAttribute("aria-expanded", "true");
    await expect(report.getByRole("listitem")).toHaveText(["First item", "Second item"]);
    await expect(report.getByText("Report summary")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("messages-open.png") });
    await reportToggle.focus();
    await page.keyboard.press("Space");
    await expect(reportToggle).toHaveAttribute("aria-expanded", "false");
    await expect(report.getByRole("listitem")).toHaveCount(0);
    const notify = (params: Record<string, unknown>) => oxd.notify("session/update", { session_id: "Aa1", ...params });
    const send = (tool_use_id: string, text: string) =>
      notify({ type: "tool_use", tool_use_id, tool_name: "send_message", input: { to: "Bb2", text } });
    const result = (tool_use_id: string, is_error: boolean) =>
      notify({ type: "tool_result", tool_use_id, result: { text: "accepted", is_error } });
    await send("send", "Outbound summary\n\n**Full message**");
    const running = article("SendMessage: Outbound summary");
    await expect(running.getByRole("img", { name: "running" })).toBeVisible();
    await expect(article("To: Recipient")).toHaveCount(0);
    await result("send", false);
    const sent = article("To: Recipient");
    await expect(sent.getByText("Outbound summary")).toBeVisible();
    await expect(running).toHaveCount(0);
    await expect(sent.getByText("Full message")).toHaveCount(0);
    await sent.getByRole("button").click();
    await expect(sent.getByRole("strong")).toHaveText("Full message");
    await oxd.notify("session/destroyed", { session_id: "Bb2" });
    const unnamed = article("To: Bb2");
    await expect(unnamed.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect(unnamed.getByRole("strong")).toHaveText("Full message");
    await send("failed", "Failed send\nNot delivered");
    await result("failed", true);
    const failed = article("SendMessage: Failed send");
    await expect(failed.getByRole("img", { name: "failed" })).toBeVisible();
    await expect(failed.getByRole("button")).toHaveCount(0);
    await send("stopped", "Stopped send\nNot delivered");
    const stopped = article("SendMessage: Stopped send");
    await expect(stopped.getByRole("img", { name: "running" })).toBeVisible();
    await notify({ type: "result" });
    await expect(stopped.getByRole("img", { name: "stopped" })).toBeVisible();
    await expect(stopped.getByRole("button")).toHaveCount(0);
    await expect(unnamed).toHaveCount(1);
    await expect(transcript.getByText("Not delivered")).toHaveCount(0);
  });
});
