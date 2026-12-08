import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  attachPixel,
  back,
  cutReply,
  expect,
  hold,
  newSession,
  openFile,
  pending,
  prompt,
  replies,
  send,
  sessionButton,
  showFiles,
  stop,
  test,
  transcript,
} from "./ui";

// A streaming reply must not rewrite an earlier row's Markdown DOM, which
// would lose its selection and spend time laying the text out again.
test("a streamed delta leaves earlier reply DOM alone", async ({ ox: page }) => {
  await newSession(page, "Earlier reply");
  const previous = replies(page).first();
  const monitor = await previous.evaluateHandle((element) => {
    const node = element.firstElementChild?.firstElementChild;
    const result = { count: 0, original: node, element };
    const observer = new MutationObserver((records) => {
      result.count += records.length;
    });
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return { result, observer };
  });
  const text = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText(`You said: ${text}`);
  await expect(stop(page)).toHaveCount(0);
  expect(
    await monitor.evaluate(({ result, observer }) => {
      observer.disconnect();
      return {
        mutations: result.count,
        retained: result.element.isConnected && result.original === result.element.firstElementChild?.firstElementChild,
      };
    }),
  ).toEqual({ mutations: 0, retained: true });
  await monitor.dispose();
});

test("scrolling to earlier history extends the window without losing the rows in view", async ({ ox: page }) => {
  await newSession(page, "Start of history");
  await prompt(page).fill("stream 1");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("line 100");
  await expect(stop(page)).toHaveCount(0);
  const earliest = replies(page).getByText("line 1", { exact: true });
  const first = await replies(page).first().textContent();
  if (!first) throw new Error("no rows in the window");
  const anchor = replies(page).getByText(first, { exact: true });
  await expect(earliest).toHaveCount(0);
  const relativeTop = async () => (await anchor.boundingBox())!.y - (await transcript(page).boundingBox())!.y;
  const before = (await relativeTop()) + (await transcript(page).evaluate((el) => el.scrollTop));
  await transcript(page).hover();
  await page.mouse.wheel(0, -5000);
  await expect(earliest).toHaveCount(1);
  await expect(anchor).toBeInViewport();
  await expect.poll(async () => Math.abs((await relativeTop()) - before)).toBeLessThanOrEqual(1);
  await expect(earliest).not.toBeInViewport();
  await page.mouse.wheel(0, -5000);
  await expect(earliest).toBeInViewport();
});

test("returning from a file retains the earlier history in view", async ({ ox: page, services }) => {
  writeFileSync(join(services.workspace, "notes.txt"), "notes\n");
  await newSession(page, "Start of history");
  await showFiles(page);
  await prompt(page).fill("stream 1");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("line 100");
  await expect(stop(page)).toHaveCount(0);
  const first = replies(page).getByText("line 1", { exact: true });
  await transcript(page).hover();
  await page.mouse.wheel(0, -5000);
  await expect(first).toBeAttached();
  await page.mouse.wheel(0, -5000);
  await expect(first).toBeInViewport();
  await openFile(page, "notes.txt");
  await expect(page.getByRole("region", { name: "File" })).toHaveText("notes");
  await back(page).click();
  await expect(first).toBeInViewport();
});

test("returning from a file while following shows output that arrived behind it", async ({ ox: page, services }) => {
  writeFileSync(join(services.workspace, "notes.txt"), "notes\n");
  await newSession(page, "Start of history");
  await showFiles(page);
  const request = await hold(page, "session/send");
  await prompt(page).fill("stream 20");
  await prompt(page).press("Enter");
  await request.arrived;
  await openFile(page, "notes.txt");
  await expect(page.getByRole("region", { name: "File" })).toHaveText("notes");
  request.release();
  const session = sessionButton(page, "Start of history");
  await expect(session).toHaveAccessibleDescription(/^Running/);
  await expect(session).toHaveAccessibleDescription(/^Idle/);
  await back(page).click();
  await expect(replies(page).last()).toHaveText("line 100");
  await expect(replies(page).last()).toBeInViewport();
});

test("reconnecting while away retains the transcript position", async ({ ox: page, services }) => {
  await newSession(page, "Start of history");
  await prompt(page).fill("stream 1");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("line 100");
  await expect(stop(page)).toHaveCount(0);
  await transcript(page).hover();
  await page.mouse.wheel(0, -5000);
  await expect(replies(page).getByText("line 1", { exact: true })).toBeAttached();
  await page.mouse.wheel(0, -5000);
  const first = replies(page).getByText("line 1", { exact: true });
  await expect(first).toBeInViewport();
  const top = async () => (await first.boundingBox())?.y;
  const before = await top();
  await prompt(page).fill("draft");
  const snapshot = await hold(page, "session/get");
  await services.restartRelay();
  await snapshot.arrived;
  await expect(send(page)).toBeDisabled();
  snapshot.release();
  await expect(send(page)).toBeEnabled();
  await expect.poll(top).toBe(before);
});

test("a wheel intent without transcript movement does not stop following", async ({ ox: page }) => {
  await newSession(page, Array.from({ length: 750 }, (_, i) => `word${i}`).join(" "));
  await prompt(page).fill("stream 20");
  await prompt(page).press("Enter");
  await expect(replies(page).getByText("line 10", { exact: true })).toBeAttached();
  await expect.poll(() => transcript(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await transcript(page).dispatchEvent("wheel", { deltaY: -100, ctrlKey: true });
  await expect(replies(page).last()).toHaveText("line 100");
  await expect(replies(page).last()).toBeInViewport();
  await expect(stop(page)).toHaveCount(0);
});

test("an untracked jump to the top makes earlier history reachable", async ({ ox: page }) => {
  await newSession(page, "Start of history");
  await prompt(page).fill("stream 1");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("line 100");
  await expect(stop(page)).toHaveCount(0);
  const earlier = replies(page).getByText("line 1", { exact: true });
  await expect(earlier).toHaveCount(0);
  await transcript(page).evaluate((el) => (el.scrollTop = 0));
  await expect(earlier).toBeAttached();
  await transcript(page).hover();
  await page.mouse.wheel(0, -5000);
  await expect(earlier).toBeInViewport();
});

test("a taken image prompt is not duplicated while its send reply is outstanding", async ({ ox: page }) => {
  const cutoff = await cutReply(page, "message_id");
  await page.reload();
  await newSession(page, "Start of history");
  await attachPixel(page);
  await prompt(page).fill("look");
  await cutoff.arm();
  await prompt(page).press("Enter");
  await cutoff.cut;
  await expect(transcript(page).getByRole("region", { name: "Prompt images" })).toBeVisible();
  await expect(pending(page)).toHaveCount(0);
});

test("a streaming reply preserves a selection in its growing row", async ({ ox: page }) => {
  await newSession(page, "Start of history");
  const text = Array.from({ length: 100 }, (_, i) => `word${i}`).join(" ");
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  const reply = replies(page).last();
  await expect(reply).toContainText("You said: word0");
  await reply.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const node = walker.nextNode();
    if (!node) throw Error("no reply text");
    document.getSelection()?.setBaseAndExtent(node, 0, node, 8);
  });
  await expect(reply).toHaveText(`You said: ${text}`);
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("You said");
});

for (const [layout, viewport] of Object.entries({
  phone: { width: 390, height: 700 },
  desktop: { width: 1280, height: 720 },
})) {
  test(`${layout}: jumping to the bottom clears the overlaid composer`, async ({ ox: page }) => {
    await page.setViewportSize(viewport);
    await newSession(page, "Start of history");
    await prompt(page).fill("stream 1");
    await send(page).click();
    const last = replies(page).last();
    await expect(last).toHaveText("line 100");
    await expect(stop(page)).toHaveCount(0);
    const composer = page.getByRole("region", { name: "Composer" });
    const boundary = async () => {
      const row = (await last.boundingBox())!;
      const box = (await composer.boundingBox())!;
      const log = (await transcript(page).boundingBox())!;
      return { rowClear: row.y + row.height <= box.y, overlap: log.y + log.height > box.y };
    };
    await expect.poll(boundary).toEqual({ rowClear: true, overlap: true });
    await prompt(page).fill("draft line\n".repeat(8));
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect.poll(boundary).toEqual({ rowClear: true, overlap: true });
    await transcript(page).hover();
    await page.mouse.wheel(0, -5000);
    await expect(last).not.toBeInViewport();
    const jump = page.getByRole("button", { name: "Scroll to Bottom" });
    await jump.click();
    await expect(jump).toHaveCount(0);
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect.poll(boundary).toEqual({ rowClear: true, overlap: true });
  });
}

test("a long reasoning header wraps when opened on a phone", async ({ ox: page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await newSession(page, "Start of history");
  await prompt(page).fill(`think ${"Reasoning needs space. ".repeat(20)}\n\nMore detail`);
  await send(page).click();
  const reasoning = transcript(page).getByRole("region", { name: "Reasoning" });
  const header = reasoning.getByRole("button", { name: "Reasoning" });
  await expect(header).toBeAttached();
  await header.click();
  await expect(reasoning.getByText("More detail", { exact: true })).toBeVisible();
  await expect.poll(() => transcript(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("a failed highlighting worker leaves code readable", async ({ ox: page }) => {
  await newSession(page, "Start of history");
  let failed!: () => void;
  const requested = new Promise<void>((resolve) => {
    failed = resolve;
  });
  await page.route("**/highlight.worker-*.js", async (route) => {
    await route.abort();
    failed();
  });
  await prompt(page).fill("```js\nconst first = 1;\n```");
  await prompt(page).press("Enter");
  await requested;
  await expect(transcript(page).getByRole("article", { name: "Prompt" }).last().getByRole("code")).toContainText(
    "const first = 1;",
  );
  await expect(stop(page)).toHaveCount(0);
  await prompt(page).fill("```js\nconst second = 2;\n```");
  await expect(send(page)).toBeEnabled();
  await prompt(page).press("Enter");
  await expect(transcript(page).getByRole("article", { name: "Prompt" }).last().getByRole("code")).toContainText(
    "const second = 2;",
  );
});
