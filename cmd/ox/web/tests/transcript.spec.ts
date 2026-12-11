import { fileDirectory } from "./fileDirectory.ts";
import { expect, test } from "./oxd.ts";

test.use({
  scene: {
    workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Field notes", state: "running", ago: 1 }] }],
    histories: {
      Aa1: [
        {
          type: "prompt",
          text: "Read *carefully*.\nKeep both lines.\n\n![A diagram](photo.png)",
          images: ["wide", "tall"],
        },
        { type: "text", text: "## First block\n\nSecond block is **still" },
      ],
    },
    images: {
      wide: { size: "640x320", fill: "gradient:#ff3b30-#ff9500" },
      tall: { size: "500x800", fill: "gradient:#af52de-#5856d6" },
    },
  },
});

test("streams selectable Markdown across blocks and keeps the prompt's line break", async ({ page, oxd }, info) => {
  await page.goto("/#Aa1");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript.getByRole("emphasis")).toHaveText("carefully");
  const prompt = transcript.getByRole("paragraph").filter({ hasText: "Keep both lines." });
  // biome-ignore lint/performance/useDomNodeTextContent: the rendered line break is the behavior under test.
  await expect.poll(() => prompt.innerText()).toBe("Read carefully.\nKeep both lines.");
  await expect(transcript.getByText("A diagram", { exact: true })).toBeVisible();
  for (const name of ["Attached image 1", "Attached image 2"]) {
    const image = transcript.getByRole("img", { name });
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
      .toBe(true);
  }
  await expect(transcript.getByRole("img")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("prompt-images.png") });
  const editor = page.getByRole("textbox", { name: "Message" });
  await editor.fill("Unsent draft");
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/rpc")
      requests.push(request.postDataJSON().method);
  });
  await transcript.getByRole("button", { name: "Open attached image 2" }).click();
  await expect(page).toHaveURL(/#Aa1\/image\/tall$/);
  const image = page.getByRole("region", { name: "File preview" }).getByRole("img", { name: "Image" });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 500))
    .toBe(true);
  if (info.project.name === "desktop") {
    await expect(page.getByRole("separator", { name: "Resize File" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await editor.click();
    await expect(editor).toBeFocused();
    await expect(image).toBeVisible();
    await page.getByRole("button", { name: "Close File" }).click();
    await expect(image).not.toBeAttached();
  } else {
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("Image", { exact: true })).toHaveCount(0);
    await expect(editor).toBeHidden();
    await page.getByRole("button", { name: "Back", exact: true }).click();
  }
  await expect(editor).toHaveValue("Unsent draft");
  if (info.project.name !== "desktop") {
    await page.goForward();
    await expect(image).toBeVisible();
    await page.goBack();
    await expect(editor).toHaveValue("Unsent draft");
  }
  expect(requests).not.toContain("session/list_folder");
  expect(requests).not.toContain("session/list_changes");
  await editor.fill("");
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
  const working = transcript.getByRole("progressbar", { name: "Working" });
  await oxd.notify("session/update", {
    session_id: "Aa1",
    type: "state",
    state: "running",
    turn_started_at: new Date(Date.now() - 65_000).toISOString(),
  });
  await oxd.notify("session/update", {
    session_id: "Aa1",
    type: "prompt_queued",
    message_id: "steer",
    text: "Check the caller.",
  });
  await expect(transcript).toMatchAriaSnapshot(`
    - group "Queued input":
      - paragraph: Check the caller.
    - progressbar "Working"
  `);
  await expect(working).toHaveText(/^1m \d+s$/);
  await page.reload();
  await expect(working).toHaveText(/^1m \d+s$/);
  await expect(working).not.toHaveText((await working.textContent())!);
});

test("pinches a phone image without zooming the chat or losing Back", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "Phone image viewer");
  await page.goto("/#Aa1");
  const open = page.getByRole("button", { name: "Open attached image 2" });
  await open.click();
  const image = page.getByRole("group", { name: "Image viewer" }).getByRole("img", { name: "Image" });
  await expect(image).toBeInViewport({ ratio: 0.99 });
  const box = (await image.boundingBox())!;
  const finger = (type: string, pointerId: number, dx: number) =>
    image.dispatchEvent(type, {
      pointerType: "touch",
      pointerId,
      clientX: box.x + box.width / 2 + dx,
      clientY: box.y + box.height / 2,
    });
  await finger("pointerdown", 1, -20);
  await finger("pointerdown", 2, 20);
  await finger("pointermove", 1, -25);
  await finger("pointermove", 2, 100);
  await finger("pointermove", 1, -100);
  await expect(image).not.toBeInViewport({ ratio: 0.5 });
  await finger("pointerup", 1, -100);
  await finger("pointerup", 2, 100);
  await page.getByRole("button", { name: "Back", exact: true }).tap();
  await expect(page).toHaveURL(/#Aa1$/);
  await open.tap();
  await expect(image).toBeInViewport({ ratio: 0.99 });
});

test.describe("file links", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [
            { id: "Aa1", label: "Review rate changes", state: "idle", ago: 5 },
            { id: "Bb2", label: "Review notes", state: "idle", worktree: true, ago: 3 },
            { id: "Cc3", label: "Check notes", state: "idle", ago: 4 },
          ],
        },
      ],
      directories: { Aa1: fileDirectory },
      images: { chart: { size: "640x320", fill: "gradient:#ff3b30-#ff9500" } },
      histories: {
        Aa1: [
          { type: "prompt", text: "Where can I review the rate change?", images: ["chart"] },
          {
            type: "text",
            text: "The [notes](docs/README.md) describe the new [rate](/Users/sam/Developer/atlas/src/rate%20%231.ts#L1). The [site](https://example.org) has the published schedule. No change is needed to [hosts](/etc/hosts). Preview: http://127.0.0.1:62536.",
          },
          { type: "done" },
          {
            type: "message",
            from: "Bb2",
            from_label: "Review notes",
            text: "My checkout has a separate copy: [mine](docs/README.md).",
          },
          {
            type: "message",
            from: "Cc3",
            from_label: "Check notes",
            text: "I checked our [shared notes](docs/README.md).",
          },
        ],
      },
    },
  });
  test("shares one desktop preview between the tree and transcript and restores it with the session", async ({
    page,
  }, info) => {
    test.skip(info.project.name !== "desktop", "Desktop preview split");
    await page.goto("/#Aa1/files/docs/README.md");
    const preview = page.getByRole("region", { name: "File preview" });
    await expect(preview).toHaveText("Linked notes");
    await page.getByRole("button", { name: "Open attached image 1" }).click();
    const image = preview.getByRole("img", { name: "Image" });
    await expect(image).toBeVisible();
    const sessions = page.getByRole("navigation", { name: "Sessions" });
    await sessions.getByRole("button", { name: "Review notes", exact: true }).click();
    await expect(preview).not.toBeAttached();
    await sessions.getByRole("button", { name: "Review rate changes", exact: true }).click();
    await expect(image).toBeVisible();
    await page
      .getByRole("region", { name: "File tree" })
      .getByRole("button", { name: "README.md", exact: true })
      .click();
    await expect(preview).toHaveText("Root notes");
  });

  test("opens a plain URL from the transcript", async ({ page }) => {
    const url = "http://127.0.0.1:62536";
    await page.route(`${url}/`, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Preview</h1>" }));
    await page.goto("/#Aa1");
    await page.getByRole("link", { name: url, exact: true }).click();
    await expect(page).toHaveURL(`${url}/`);
    await expect(page.getByRole("heading", { name: "Preview" })).toBeVisible();
  });

  test("opens files from the transcript without leaving the session directory", async ({ page }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const link = (name: string) => transcript.getByRole("link", { name, exact: true });
    await expect(link("notes")).toHaveAttribute("href", "#Aa1/files/docs/README.md");
    await expect(link("rate")).toHaveAttribute("href", "#Aa1/files/src/rate%20%231.ts");
    await expect(link("site")).toHaveJSProperty("href", "https://example.org/");
    await expect(link("shared notes")).toHaveAttribute("href", "#Aa1/files/docs/README.md");
    for (const name of ["hosts", "mine"]) {
      await expect(transcript.getByText(name, { exact: false })).toBeVisible();
      await expect(link(name)).toHaveCount(0);
    }
    const originalLength = await page.evaluate(() => history.length);
    const preview = page.getByRole("region", { name: "File preview" });
    await link("notes").click();
    await expect(preview.getByText("Linked notes")).toBeVisible();
    if (info.project.name === "desktop") {
      await expect.poll(() => page.evaluate(() => history.length)).toBe(originalLength);
      await expect(link("rate")).toBeVisible();
      await page.getByRole("button", { name: "Close File", exact: true }).click();
    } else await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(/#Aa1$/);
    await link("rate").click();
    await expect(preview).toContainText("const firstRate = 1;");
  });
});

const paragraphs = (label: string, count = 50) =>
  Array.from({ length: count }, (_, i) => `${label} ${i + 1}.`).join("\n\n");

test.describe("reply fragments", () => {
  test.use({
    scene: {
      workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }],
      histories: {
        Aa1: [
          { type: "text", text: `## Install\n\n${paragraphs("Note")}\n\n[install](#install) [missing](#missing)` },
          { type: "done" },
        ],
      },
    },
  });
  test("a fragment link in a reply scrolls to its heading without leaving the session", async ({ page }) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const link = transcript.getByRole("link", { name: "install" });
    const install = transcript.getByRole("heading", { name: "Install" });
    const title = page.getByRole("heading", { name: "Alpha", exact: true });
    await expect(link).toBeInViewport();
    await expect(install).not.toBeInViewport();
    const length = await page.evaluate(() => history.length);
    await transcript.getByRole("link", { name: "missing" }).click();
    await expect(page).toHaveURL(/#Aa1$/);
    await expect(title).toBeVisible();
    await expect(install).not.toBeInViewport();
    await link.click();
    await expect(install).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveURL(/#Aa1$/);
    await expect(title).toBeVisible();
    expect(await page.evaluate(() => history.length)).toBe(length);
  });
});

test.describe("following", () => {
  test.use({
    scene: {
      workspaces: [
        { name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Field notes", state: "running", ago: 1 }] },
      ],
      histories: { Aa1: [{ type: "text", text: paragraphs("Field note") }] },
      session_overrides: { Aa1: { accept_prompts: true } },
    },
  });
  test("opens at the last passage and follows only while the reader stays there", async ({ page, oxd }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const jump = page.getByRole("button", { name: "Scroll to Bottom" });
    const line = (name: string) => transcript.getByText(name, { exact: true });
    const notify = (type: string, text: string) => oxd.notify("session/update", { session_id: "Aa1", type, text });
    const scroll = async (down: boolean) => {
      if (info.project.name === "desktop") {
        await transcript.hover();
        await page.mouse.wheel(0, down ? 10000 : -10000);
      } else {
        await transcript.focus();
        await page.keyboard.press(down ? "End" : "Home");
      }
    };
    const start = line("Field note 1.");
    await expect(line("Field note 50.")).toBeInViewport();
    await expect(start).not.toBeInViewport();
    await notify("text_delta", `\n\n${paragraphs("New note")}`);
    await expect(line("New note 50.")).toBeInViewport();
    await page.screenshot({ path: info.outputPath("following.png") });
    await scroll(false);
    await expect(start).toBeInViewport();
    await expect(jump).toBeInViewport();
    await notify("prompt", "Remote question");
    await notify("text_delta", "Remote answer");
    await expect(line("Remote answer")).toBeAttached();
    await expect(line("Remote question")).not.toBeInViewport();
    await expect(line("Remote answer")).not.toBeInViewport();
    await expect(start).toBeInViewport();
    await page.screenshot({ path: info.outputPath("away.png") });
    await scroll(true);
    await expect(jump).toHaveCount(0);
    await expect(line("Remote answer")).toBeInViewport();
    await notify("text_delta", `\n\n${paragraphs("Followed")}`);
    await expect(line("Followed 50.")).toBeInViewport();
    await transcript.evaluate((el) => el.scrollBy(0, -200));
    await expect(jump).toBeInViewport();
    const original = page.viewportSize()!;
    await page.setViewportSize({ ...original, height: original.height + 300 });
    await expect(line("Followed 50.")).toBeInViewport();
    await expect(jump).toBeInViewport();
    await jump.click();
    await expect(jump).toHaveCount(0);
    await page.setViewportSize(original);
    await expect(line("Followed 50.")).toBeInViewport();
    await scroll(false);
    await expect(start).toBeInViewport();
    await page.getByRole("textbox", { name: "Message" }).fill("Local question");
    if (info.project.name === "desktop") await page.keyboard.press("Meta+Enter");
    else await page.getByRole("button", { name: "Steer", exact: true }).click();
    await expect(line("Local question")).toBeInViewport();
    await expect(jump).toHaveCount(0);
    await notify("text_delta", `\n\n${paragraphs("Final note")}`);
    await expect(line("Final note 50.")).toBeInViewport();
  });
});

test("an unavailable stored image fails in the preview and dismissal restores chat", async ({ page }, info) => {
  await page.goto("/#Aa1/image/missing");
  await expect(page.getByRole("heading", { name: "Can’t Open File" })).toBeVisible();
  await expect(page.getByText("image not found")).toBeVisible();
  await page
    .getByRole("button", { name: info.project.name === "desktop" ? "Close File" : "Back", exact: true })
    .click();
  await expect(page).toHaveURL(/#Aa1$/);
  await expect(page.getByRole("heading", { name: "Field notes" })).toBeVisible();
});

test("can drag to select transcript text beside an open image", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Desktop preview split");
  await page.goto("/#Aa1/image/wide");
  await expect(page.getByRole("group", { name: "Image viewer" }).getByRole("img")).toBeVisible();
  const heading = page.getByRole("heading", { name: "First block" });
  const paragraph = page.getByText("Second block is **still", { exact: true });
  const start = (await heading.boundingBox())!;
  const end = (await paragraph.boundingBox())!;
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, { steps: 12 });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toMatch(/First block\s+Second block/);
  await page.mouse.up();
});

test("zooms a desktop image with the wheel and drags its clipped edge into view", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mouse gestures");
  await page.goto("/#Aa1/image/wide");
  const image = page.getByRole("group", { name: "Image viewer" }).getByRole("img", { name: "Image" });
  await expect(image).toBeInViewport({ ratio: 0.99 });
  const box = (await image.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.wheel(0, -500);
  await expect(image).not.toBeInViewport({ ratio: 0.75 });
  const leftEdgeVisible = () =>
    image.evaluate((img) => {
      const { left, top, height } = img.getBoundingClientRect();
      return document.elementFromPoint(left + 1, top + height / 2) === img;
    });
  await expect.poll(leftEdgeVisible).toBe(false);
  await page.mouse.move(box.x + 10, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 10, y, { steps: 16 });
  await page.mouse.up();
  await expect.poll(leftEdgeVisible).toBe(true);
  await page.mouse.wheel(0, 600);
  await expect(image).toBeInViewport({ ratio: 0.99 });
});

test.describe("long history", () => {
  test.use({
    scene: {
      workspaces: [
        { name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Expedition log", state: "running", ago: 1 }] },
      ],
      histories: {
        Aa1: [
          ...Array.from({ length: 48 }, (_, i) => [
            i === 28
              ? { type: "prompt", text: "Survey photograph", images: ["survey"] }
              : { type: "text", text: `## Station ${i + 1}\n\n${paragraphs("Observation", 4)}` },
            {
              type: "call",
              tool: "Bash",
              input: { command: `inspect station-${i + 1}`, description: `Inspect station ${i + 1}` },
              result: "Survey complete",
            },
          ]).flat(),
          { type: "text", text: "Live field report" },
        ],
      },
      images: { survey: { size: "640x480", fill: "gradient:#af52de-#5856d6" } },
      session_overrides: { Aa1: { queued: [{ message_id: "next", text: "Review the expedition" }] } },
    },
  });
  test("is busy from mounting older rows until a frame draws them", async ({ page }) => {
    await page.clock.install();
    await page.goto("/#Aa1");
    const region = page.getByRole("region", { name: "Transcript" });
    const stations = region.getByRole("heading", { name: /^Station \d+$/ });
    await expect(region.getByText("Review the expedition", { exact: true })).toBeInViewport();
    await expect(region).toHaveAttribute("aria-busy", "false");
    const mounted = await stations.count();
    await page.clock.pauseAt(Date.now() + 1000);
    await region.evaluate((el) => {
      el.scrollTop = el.clientHeight - el.scrollHeight;
    });
    await expect(region).toHaveAttribute("aria-busy", "true");
    expect(await stations.count()).toBeGreaterThan(mounted);
    await page.clock.runFor(100);
    await expect(region).toHaveAttribute("aria-busy", "false");
  });

  test("opens at the end and keeps an expanded station under the reader as older rows arrive", async ({
    page,
    oxd,
  }, info) => {
    const image = Promise.withResolvers<void>();
    await page.route("**/images/Aa1/survey", async (route) => {
      await image.promise;
      await route.continue();
    });
    await page.goto("/#Aa1");
    const region = page.getByRole("region", { name: "Transcript" });
    const station = (n: number) => region.getByRole("heading", { name: `Station ${n}`, exact: true });
    const jump = page.getByRole("button", { name: "Scroll to Bottom" });
    const queue = region.getByText("Review the expedition", { exact: true });
    const update = region.getByText("An update from the field", { exact: true });
    const notify = (params: Record<string, unknown>) => oxd.notify("session/update", { session_id: "Aa1", ...params });
    await expect(queue).toBeInViewport();
    await expect(jump).not.toBeAttached();
    await expect(station(25)).not.toBeAttached();
    await page.screenshot({ path: info.outputPath("window-open.png") });
    // A keyboard scroll returns once its native animation has ended and the rows it admitted have rendered.
    const scrollKey = async (key: string) => {
      const scroll = await region.evaluateHandle((el) => ({
        ended: new Promise<void>((resolve) => el.addEventListener("scrollend", () => resolve(), { once: true })),
      }));
      await region.press(key);
      await scroll.evaluate(({ ended }) => ended);
      await scroll.dispose();
      await expect(region).toHaveAttribute("aria-busy", "false");
    };
    await scrollKey("PageUp");
    await expect(jump).toBeInViewport();
    await expect(queue).not.toBeInViewport();
    await notify({ type: "text_delta", text: "\n\nA first update" });
    await expect(region.getByText("A first update", { exact: true })).toBeAttached();
    await expect(queue).not.toBeInViewport();
    await expect(jump).toBeInViewport();
    // Choose a station whose header is visible just outside the admission threshold,
    // rather than making a particular station's text match the viewport height.
    await region.evaluate((el) => {
      const oldest = el.clientHeight - el.scrollHeight;
      el.scrollTop = oldest + el.clientHeight + 1;
    });
    const bounds = (await region.boundingBox())!;
    const headers = region.getByRole("button", { name: /^Bash: Inspect station \d+ \(done\)$/ });
    const visibleName = await headers.evaluateAll((elements, { y, height }) => {
      const visible = elements.find((el) => {
        const box = el.getBoundingClientRect();
        return box.top >= y && box.bottom <= y + height;
      });
      return visible?.getAttribute("aria-label");
    }, bounds);
    const header = region.getByRole("button", { name: visibleName!, exact: true });
    await expect(header).toBeInViewport();
    await header.click();
    await expect(header).toHaveAttribute("aria-expanded", "true");
    await expect(station(25)).not.toBeAttached();
    const point = await region.evaluate(
      (el, header) => {
        const oldest = el.clientHeight - el.scrollHeight;
        el.scrollTop = oldest + el.clientHeight - 1;
        const box = header.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      },
      (await header.elementHandle())!,
    );
    const holds = () =>
      expect.poll(() => header.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), point)).toBe(true);
    await expect(station(25)).toBeAttached();
    await holds();
    image.resolve();
    const photo = region.getByRole("img", { name: "Attached image 1" });
    await expect.poll(() => photo.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await holds();
    await notify({ type: "text_delta", text: "\n\nAn update from the field" });
    await expect(update).toBeAttached();
    await expect(queue).not.toBeInViewport();
    await notify({ type: "prompt_cancelled", message_id: "next" });
    await expect(queue).not.toBeAttached();
    await expect(header).toHaveAttribute("aria-expanded", "true");
    await expect(jump).toBeInViewport();
    await holds();
    const thumbnail = region.getByRole("button", { name: "Open attached image 1" });
    await thumbnail.scrollIntoViewIfNeeded();
    await expect(thumbnail).toBeInViewport();
    await thumbnail.click();
    await expect(page.getByRole("region", { name: "File preview" }).getByRole("img", { name: "Image" })).toBeVisible();
    await page
      .getByRole("button", { name: info.project.name === "desktop" ? "Close File" : "Back", exact: true })
      .click();
    await expect(thumbnail).toBeInViewport();
    await expect(jump).toBeInViewport();
    await expect(header).toHaveAttribute("aria-expanded", "true");
    await page.screenshot({ path: info.outputPath("window-retained.png") });
    await expect(station(9)).not.toBeAttached();
    // A single native Home animation can admit several windows. Only scroll again
    // when an older station is still missing, or the mounted start is not reached.
    for (const n of [17, 9, 1]) {
      if (!(await station(n).count())) await scrollKey("Home");
      await expect(station(n)).toBeAttached();
    }
    if (await region.evaluate((el) => el.scrollTop > el.clientHeight - el.scrollHeight + 1)) await scrollKey("Home");
    await expect(station(1)).toBeInViewport();
    await jump.click();
    await expect(jump).not.toBeAttached();
    await expect(update).toBeInViewport();
    await notify({ type: "text_delta", text: `\n\n${paragraphs("Returning", 60)}` });
    await expect(region.getByText("Returning 60.", { exact: true })).toBeInViewport();
    await expect(jump).not.toBeAttached();
  });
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

  await oxd.notify("session/update", { session_id: "Aa1", type: "text_delta", text: paragraphs("Before") });
  await reason("long", `Long thought\n\n${paragraphs("Inside")}`);
  const long = button("Long thought");
  const jump = page.getByRole("button", { name: "Scroll to Bottom" });
  await expect(long).toBeInViewport();
  await expect(jump).toHaveCount(0);
  const lastBox = (await long.boundingBox())!;
  const lastPoint = { x: lastBox.x + lastBox.width / 2, y: lastBox.y + lastBox.height / 2 };
  await page.mouse.click(lastPoint.x, lastPoint.y);
  await expect(jump).toBeInViewport();
  await reason("long", "\n\nStill expanding.");
  await expect(transcript.getByText("Still expanding.")).toBeAttached();
  await expect
    .poll(() => long.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), lastPoint))
    .toBe(true);
  await long.click();
  await expect(jump).toHaveCount(0);
  await oxd.notify("session/update", { session_id: "Aa1", type: "text_delta", text: paragraphs("After") });
  await expect(transcript.getByText("After 50.")).toBeInViewport();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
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
      histories: {
        Aa1: [
          { type: "call", tool: "view_image", input: { path: "notes.png" }, result: "Done", images: ["wide"] },
          { type: "call", tool: "Read", input: { file_path: "notes.md" }, result: "not displayed" },
        ],
      },
      images: { wide: { size: "480x300", fill: "gradient:#5ac8fa-#007aff" } },
      approvals: { Aa1: { tool: "Bash", input: { command, description: "Inspect command" } } },
    },
  });
  test("keeps a call in one row through approval, output and stopping", async ({ page, oxd }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const photo = transcript
      .getByRole("article", { name: "View: notes.png" })
      .getByRole("img", { name: "Result image 1" });
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await transcript.getByRole("button", { name: "Open result image 1" }).click();
    await expect(page).toHaveURL(/#Aa1\/image\/wide$/);
    const preview = page.getByRole("region", { name: "File preview" }).getByRole("img", { name: "Image" });
    await expect
      .poll(() => preview.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 480))
      .toBe(true);
    await page
      .getByRole("button", { name: info.project.name === "desktop" ? "Close File" : "Back", exact: true })
      .click();
    await expect(photo).toBeVisible();
    const read = transcript.getByRole("article", { name: "Read: notes.md" });
    await expect(read.getByText("Read", { exact: true })).toBeVisible();
    await expect(read.getByText("notes.md")).toBeVisible();
    await expect(read.getByRole("img", { name: "done" })).toBeVisible();
    await expect(read.getByRole("button")).toHaveCount(0);
    const shell = transcript.getByRole("article", { name: "Bash: Inspect command" });
    const toggle = shell.getByRole("button");
    const working = transcript.getByRole("progressbar", { name: "Working" });
    await expect(working).not.toBeAttached();
    await expect(shell.getByText("Bash", { exact: true })).toBeVisible();
    await expect(shell.getByRole("img", { name: "waiting" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Run a command?" })).toBeVisible();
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
    await notify({ type: "state", state: "running", turn_started_at: new Date(Date.now() - 65_000).toISOString() });
    await expect(page.getByRole("form", { name: "Permission request" })).toHaveCount(0);
    await expect(shell.getByRole("img", { name: "running" })).toBeVisible();
    await expect(working).not.toBeAttached();
    await page.screenshot({ path: info.outputPath("tools-running.png") });
    await shell.getByText("Inspect command").click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(shell.getByText(command)).toBeVisible();
    await expect(shell.getByRole("region", { name: "Command output" })).toHaveCount(0);
    await notify({ type: "tool_result", tool_use_id: "toolu_wait", result: { text: output, is_error: true } });
    await expect(shell.getByRole("img", { name: "failed" })).toBeVisible();
    await expect(working).toBeVisible();
    await expect(working).toHaveText(/^1m \d+s$/);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(shell).toHaveCount(1);
    const region = shell.getByRole("region", { name: "Command output" });
    await expect.poll(() => region.textContent()).toBe(output);
    await expect(region.getByRole("strong")).toHaveCount(0);
    await notify({ type: "tool_use", tool_use_id: "later", tool_name: "Edit", input: { path: "notes.md" } });
    const edit = transcript.getByRole("article", { name: "Edit: notes.md" });
    await expect(edit.getByRole("img", { name: "running" })).toBeVisible();
    await expect(working).not.toBeAttached();
    await notify({ type: "result", result: { text: "Interrupted", is_error: true, interrupted: true } });
    await expect(edit.getByRole("img", { name: "stopped" })).toBeVisible();
    await expect(working).toBeVisible();
    await notify({ type: "state", state: "idle" });
    await expect(working).not.toBeAttached();
    await expect(transcript.getByRole("img", { name: "Error" })).toBeVisible();
    await expect(transcript.getByText("Interrupted", { exact: true })).toBeVisible();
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

test.describe("Ox shell results", () => {
  const command = "npm run dev";
  const output = "  <b>literal output</b>\nSecond line\n";
  const process = { process_id: "opaque-server-id", command, started_at: "2026-12-10T08:30:00Z" };
  const launched = JSON.stringify({ ...process, state: "background", output });
  const failed = JSON.stringify({ ...process, command: "npm test", state: "exited", exit_code: 1, output });
  test.use({
    scene: {
      workspaces: [
        { name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Preview", state: "parked", paused: true, ago: 1 }] },
      ],
      histories: {
        Aa1: [
          { type: "prompt", text: "Start the server and run the tests." },
          {
            type: "call",
            tool: "mcp__ox__shell",
            input: { command, description: "Start server", background: true },
            result: launched,
          },
          {
            type: "call",
            tool: "mcp__ox__shell",
            input: { command: "npm test" },
            result: failed,
            error: true,
          },
          { type: "done" },
        ],
      },
    },
  });

  test("distinguishes background launches and exits and shows decoded literal output", async ({ page }) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const launch = transcript.getByRole("article", { name: "Shell: Start server" });
    const background = launch.getByRole("button", { name: "Shell: Start server (Background)" });
    await expect(background).toHaveAttribute("aria-expanded", "false");
    await expect(launch.getByText("Background", { exact: true })).toBeVisible();
    await background.click();
    await expect(launch.getByText(command, { exact: true })).toBeVisible();
    const region = launch.getByRole("region", { name: "Command output" });
    await expect.poll(() => region.textContent()).toBe(output);
    await expect(region.getByRole("strong")).toHaveCount(0);
    await expect(launch.getByText(/opaque-server-id/)).toHaveCount(0);
    await background.click();
    await expect(region).toHaveCount(0);

    const exit = transcript.getByRole("article", { name: "Shell: npm test" });
    const toggle = exit.getByRole("button", { name: "Shell: npm test (Exit 1)" });
    await expect(exit.getByText("Exit 1", { exact: true })).toBeVisible();
    await expect(exit.getByRole("img", { name: "failed" })).toBeVisible();
    await toggle.click();
    await expect.poll(() => exit.getByRole("region", { name: "Command output" }).textContent()).toBe(output);
    await expect(exit.getByText(/opaque-server-id/)).toHaveCount(0);
  });

  test("keeps queued detached completions collapsible on uptake and removes cancelled ones", async ({ page, oxd }) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    await expect(transcript.getByRole("article", { name: "Shell: Start server" })).toBeVisible();
    const update = (params: Record<string, unknown>) => oxd.notify("session/update", { session_id: "Aa1", ...params });
    const completion = {
      message_id: "notice",
      shell_completion: { process_id: process.process_id, command, exit_code: 0, output },
    };
    await update({ type: "prompt_queued", message_id: "user", text: "Keep watching" });
    await update({ type: "prompt_queued", ...completion });
    const queue = transcript.getByRole("group", { name: "Queued input" });
    await expect(queue.getByText("Keep watching")).toBeVisible();
    const row = queue.getByRole("article", { name: `Shell completed: ${command}` });
    const toggle = row.getByRole("button", { name: `Shell completed: ${command} (Exit 0)` });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(row.getByRole("region", { name: "Command output" })).toHaveCount(0);
    await toggle.click();
    await expect.poll(() => row.getByRole("region", { name: "Command output" }).textContent()).toBe(output);
    await expect(row.getByText(/opaque-server-id/)).toHaveCount(0);
    await update({ type: "prompt", ...completion });
    await expect(row).toHaveCount(0);
    const taken = transcript.getByRole("article", { name: `Shell completed: ${command}` });
    await expect(taken.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => taken.getByRole("region", { name: "Command output" }).textContent()).toBe(output);
    await expect(queue.getByText("Keep watching")).toBeVisible();

    const cancelled = {
      message_id: "stopped",
      shell_completion: {
        process_id: "opaque-worker-id",
        command: "npm run worker",
        signal: 15,
        stopped: true,
        output: "",
      },
    };
    await update({ type: "prompt_queued", ...cancelled });
    const stopped = queue.getByRole("button", { name: "Shell completed: npm run worker (Stopped · Signal 15)" });
    await expect(stopped).toBeVisible();
    await update({ type: "prompt_cancelled", ...cancelled });
    await expect(stopped).toHaveCount(0);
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
      session_overrides: {
        Aa1: {
          queued: [
            { message_id: "queued-image", text: "", images: ["wide", "tall", "square"] },
            { message_id: "queued-message", text: "Pending top-level message", from: "top", from_label: "Top level" },
          ],
        },
      },
      images: {
        wide: { size: "640x320", fill: "gradient:#ff3b30-#ff9500" },
        tall: { size: "500x800", fill: "gradient:#af52de-#5856d6" },
        square: { size: "600x600", fill: "gradient:#00c7be-#34c759" },
      },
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
    const queue = transcript.getByRole("group", { name: "Queued input" });
    const queuedImage = queue.getByRole("img", { name: "Attached image 1" });
    await expect(queuedImage).toBeVisible();
    await expect
      .poll(() => queuedImage.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
      .toBe(true);
    await expect(queue.getByRole("article", { name: "From: Top level" })).toHaveText(/Pending top-level message/);
    const reports = {
      message_id: "queued-reports",
      reports: [
        {
          from: "child-id",
          from_label: "Child title",
          from_name: "queued-worker",
          text: "Queued summary\n\n**Full report**",
        },
        { from: "child-id", from_label: "Child title", from_name: "queued-worker", text: "Second report" },
      ],
    };
    await notify({ type: "prompt_queued", ...reports });
    const queuedReport = queue
      .getByRole("article", { name: "From: queued-worker" })
      .filter({ hasText: "Queued summary" });
    await queuedReport.getByRole("button").click();
    await expect(queuedReport.getByRole("strong")).toHaveText("Full report");
    await page.screenshot({ path: info.outputPath("queued-input.png") });
    await notify({
      type: "prompt_cancelled",
      message_id: "queued-message",
      error: "Pi refused the input: unavailable",
      text: "Pending top-level message",
      from: "top",
      from_label: "Top level",
    });
    await expect(transcript.getByText("Pending top-level message")).toHaveCount(0);
    await expect(transcript.getByText("Pi refused the input: unavailable")).toBeVisible();
    await notify({ type: "prompt", message_id: "queued-image", images: ["wide", "tall", "square"] });
    await expect(queuedImage).toHaveCount(0);
    const takenImage = transcript.getByRole("img", { name: "Attached image 1" });
    await expect(takenImage).toHaveCount(1);
    await expect
      .poll(() => takenImage.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
      .toBe(true);
    await notify({ type: "prompt", ...reports });
    await expect(queue).toHaveCount(0);
    const takenReport = article("From: queued-worker").filter({ hasText: "Full report" });
    await expect(takenReport.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect(takenReport.getByRole("strong")).toHaveText("Full report");
    await expect(article("From: queued-worker")).toHaveCount(2);
    await expect(transcript.getByText("Second report")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("taken-input.png") });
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
    await notify({ type: "exited", error: "Process exited\n<literal reason>" });
    await notify({ type: "parked" });
    await expect(stopped.getByRole("img", { name: "stopped" })).toBeVisible();
    await expect(transcript.getByRole("img", { name: "Error" })).toHaveCount(2);
    await expect(transcript.getByText("Process exited <literal reason>")).toBeVisible();
    await expect(article("From: other").getByText("Turn failed: Interrupted")).toBeVisible();
    await page.screenshot({ path: info.outputPath("exit-error.png") });
    await expect(stopped.getByRole("button")).toHaveCount(0);
    await expect(unnamed).toHaveCount(1);
    await expect(transcript.getByText("Not delivered")).toHaveCount(0);
  });
});
