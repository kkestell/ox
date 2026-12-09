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
