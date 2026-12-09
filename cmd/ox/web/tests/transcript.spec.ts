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
