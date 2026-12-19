import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestInfo } from "@playwright/test";
import { advance, claudeScript } from "./claude.ts";
import { fileDirectory } from "./fileDirectory.ts";
import { gif, png } from "./imageFiles.ts";
import { expect, type Ox, test } from "./oxd.ts";

const session = { session_id: "Aa1" };
const send = (oxd: Ox, text: string) => oxd.rpc("session/send", { ...session, text });
function scripted(body: string) {
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring.
  return async ({}, use: (path: string) => Promise<void>, info: TestInfo) => use(claudeScript(info, body));
}
const deltas = `
def text(value):
    emit({"type":"stream_event", "event":{"type":"content_block_delta", "delta":{"type":"text_delta", "text":value}}})
def think(value):
    emit({"type":"stream_event", "event":{"type":"content_block_delta", "delta":{"type":"thinking_delta", "thinking":value}}})
`;
const toolCalls = `
def tool_use(id, name, args):
    emit({"type":"assistant", "message":{"content":[{"type":"tool_use", "id":id, "name":name, "input":args}]}})
def result(id, value, failed=False):
    emit({"type":"user", "message":{"content":[{"type":"tool_result", "tool_use_id":id, "content":value, "is_error":failed}]}})
`;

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

test("keeps the prompt's line break and opens its attached images", async ({ page, oxd }, info) => {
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
    await expect(page.getByRole("tab", { name: "Image", selected: true })).toBeVisible();
    await expect(page.getByRole("separator", { name: "Resize Split" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await editor.click();
    await expect(editor).toBeFocused();
    await expect(image).toBeVisible();
    await page.getByRole("button", { name: "Close Image" }).click();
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
  const working = transcript.getByRole("progressbar", { name: "Working" });
  await send(oxd, "Check the caller.");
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

test.describe("streaming Markdown", () => {
  test.use({
    scene: {
      workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Notes", state: "parked", ago: 1 }] }],
      histories: { Aa1: [] },
    },
    claude: scripted(`${deltas}
take()
text("## First block\\n\\nSecond block is **still")
step(); text(" arriving**.")
step(); text(${JSON.stringify("\n\n```typescript\nconst count = 2;\n")})
step(); text(${JSON.stringify("return count + 1;\n```")})`),
  });
  test("streams selectable Markdown across blocks", async ({ page, oxd }, info) => {
    await page.goto("/#Aa1");
    await send(oxd, "Write the notes.");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const first = transcript.getByRole("heading", { name: "First block" });
    await expect(first).toBeVisible();
    await expect(transcript.getByText("Second block is **still")).toBeVisible();
    await advance(info);
    await expect(transcript.getByRole("strong")).toHaveText("still arriving");
    await advance(info);
    const code = transcript.getByRole("code");
    await expect(code).toHaveText(/^const count = 2;\n$/);
    await advance(info);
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
            {
              id: "Aa1",
              label: "Review rate changes",
              state: "idle",
              ago: 5,
              children: [{ id: "Bb2", label: "Review notes", state: "idle", worktree: true, ago: 3 }],
            },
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
            text: "The [notes](docs/README.md) describe the new [rate](src/rate%20%231.ts#L1). The [site](https://example.org) has the published schedule. No change is needed to [hosts](/etc/hosts). Preview: http://127.0.0.1:62536.",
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
          { type: "done" },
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

  test("opens files from the transcript in the viewing directory and a peer checkout", async ({ page, oxd }, info) => {
    const file = join(oxd.dir, "absolute-link.jsonl");
    writeFileSync(
      file,
      JSON.stringify({ type: "text_delta", text: `[absolute rate](${oxd.dir}/Developer/atlas/src/rate%20%231.ts#L1)` }),
    );
    await send(oxd, `play 0 ${file}`);
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const link = (name: string) => transcript.getByRole("link", { name, exact: true });
    await expect(link("notes")).toHaveAttribute("href", "#Aa1/files/docs/README.md");
    await expect(link("rate")).toHaveAttribute("href", "#Aa1/files/src/rate%20%231.ts");
    await expect(link("absolute rate")).toHaveAttribute("href", "#Aa1/files/src/rate%20%231.ts");
    await expect(link("site")).toHaveJSProperty("href", "https://example.org/");
    await expect(link("shared notes")).toHaveAttribute("href", "#Aa1/files/docs/README.md");
    await expect(link("mine")).toHaveAttribute("href", `#Aa1/files/${oxd.dir}/worktrees/Bb2/docs/README.md`);
    await expect(transcript.getByText("hosts", { exact: false })).toBeVisible();
    await expect(link("hosts")).toHaveCount(0);
    const originalLength = await page.evaluate(() => history.length);
    const preview = page.getByRole("region", { name: "File preview" });
    await link("mine").click();
    await expect(preview.getByText("Linked notes")).toBeVisible();
    if (info.project.name === "desktop") {
      await expect(page.getByRole("tab", { name: "README.md" })).toHaveAttribute(
        "title",
        `${oxd.dir}/worktrees/Bb2/docs/README.md`,
      );
      await expect.poll(() => page.evaluate(() => history.length)).toBe(originalLength);
      await expect(link("rate")).toBeVisible();
      await page.getByRole("button", { name: "Close README.md", exact: true }).click();
    } else {
      await expect(page.getByText(`${oxd.dir}/worktrees/Bb2/docs`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Back", exact: true }).click();
    }
    await expect(page).toHaveURL(/#Aa1$/);
    await link("rate").click();
    await expect(preview).toContainText("const firstRate = 1;");
  });

  test("opens the original checkout's files from a worktree session", async ({ page, oxd }, info) => {
    const repo = join(oxd.dir, "Developer", "atlas");
    const notes = join(repo, "docs", "README.md");
    const root = join(repo, "README.md");
    const replay = join(oxd.dir, "workspace-links.jsonl");
    writeFileSync(
      replay,
      JSON.stringify({
        type: "text_delta",
        text: `See [notes](file://${notes}) or ${root}. Code: \`${root}\`. Outside: /etc/hosts.`,
      }),
    );
    await oxd.rpc("session/send", { session_id: "Bb2", text: `play 0 ${replay}` });
    await page.goto("/#Bb2");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const notesLink = transcript.getByRole("link", { name: "notes", exact: true });
    const rootLink = transcript.getByRole("link", { name: root, exact: true });
    await expect(notesLink).toHaveAttribute("href", `#Bb2/files/${notes}`);
    await expect(rootLink).toHaveAttribute("href", `#Bb2/files/${root}`);
    const code = transcript.getByRole("code");
    await expect(code).toHaveText(root);
    await expect(code.getByRole("link")).toHaveCount(0);
    await expect(transcript.getByText("Outside: /etc/hosts.", { exact: false })).toBeVisible();
    await expect(transcript.getByRole("link", { name: "/etc/hosts" })).toHaveCount(0);

    const originalLength = await page.evaluate(() => history.length);
    const preview = page.getByRole("region", { name: "File preview" });
    const read = page.waitForRequest(
      (request) => request.method() === "POST" && request.postDataJSON()?.method === "session/read_file",
    );
    await notesLink.click();
    expect((await read).postDataJSON().params).toEqual({ session_id: "Bb2", path: notes });
    await expect(preview.getByText("Linked notes")).toBeVisible();
    if (info.project.name === "desktop") {
      await expect(page.getByRole("tab", { name: "README.md" })).toHaveAttribute("title", notes);
      await expect.poll(() => page.evaluate(() => history.length)).toBe(originalLength);
      await expect(notesLink).toBeVisible();
      await page.getByRole("button", { name: "Close README.md", exact: true }).click();
    } else {
      await expect(page.getByText(join(repo, "docs"), { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Back", exact: true }).click();
    }
    await expect(page).toHaveURL(/#Bb2$/);
    await expect(transcript).toBeVisible();
    await rootLink.click();
    await expect(preview.getByText("Root notes")).toBeVisible();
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
          { type: "prompt", text: "How do I install it?" },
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
        { name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Field notes", state: "parked", ago: 1 }] },
      ],
      histories: { Aa1: [] },
    },
    claude: scripted(`${deltas}
take(); text(${JSON.stringify(paragraphs("Field note"))})
step(); text(${JSON.stringify(`\n\n${paragraphs("New note")}`)})
take(); text("Remote answer")
step(); text(${JSON.stringify(`\n\n${paragraphs("Followed")}`)})
take()
step(); text(${JSON.stringify(paragraphs("Final note"))})`),
  });
  test("opens at the last passage and follows only while the reader stays there", async ({ page, oxd }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const jump = page.getByRole("button", { name: "Scroll to Bottom" });
    const line = (name: string) => transcript.getByText(name, { exact: true });
    await send(oxd, "Start the notes.");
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
    await advance(info);
    await expect(line("New note 50.")).toBeInViewport();
    await page.screenshot({ path: info.outputPath("following.png") });
    await scroll(false);
    await expect(start).toBeInViewport();
    await expect(jump).toBeInViewport();
    await send(oxd, "Remote question");
    await expect(line("Remote answer")).toBeAttached();
    await expect(line("Remote question")).not.toBeInViewport();
    await expect(line("Remote answer")).not.toBeInViewport();
    await expect(start).toBeInViewport();
    await page.screenshot({ path: info.outputPath("away.png") });
    await scroll(true);
    await expect(jump).toHaveCount(0);
    await expect(line("Remote answer")).toBeInViewport();
    await advance(info);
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
    await advance(info);
    await expect(line("Final note 50.")).toBeInViewport();
  });
});

test("an unavailable stored image fails in the preview and dismissal restores chat", async ({ page }, info) => {
  await page.goto("/#Aa1/image/missing");
  await expect(page.getByRole("heading", { name: "Can’t Open File" })).toBeVisible();
  await expect(page.getByText("image not found")).toBeVisible();
  await page
    .getByRole("button", { name: info.project.name === "desktop" ? "Close Image" : "Back", exact: true })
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
        { name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Expedition log", state: "parked", ago: 1 }] },
      ],
      histories: {
        Aa1: [
          { type: "prompt", text: "Survey the stations." },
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
          { type: "done" },
        ],
      },
      images: { survey: { size: "640x480", fill: "gradient:#af52de-#5856d6" } },
    },
    claude: scripted(`${deltas}
take(); text("Live field report")
pending = receive()
step(); text("\\n\\nA first update")
step(); text("\\n\\nAn update from the field")
step(); emit({"type":"command_lifecycle", "state":"cancelled", "command_uuid":pending["uuid"]})
step(); text(${JSON.stringify(`\n\n${paragraphs("Returning", 60)}`)})`),
  });
  test.beforeEach(async ({ oxd }) => {
    await send(oxd, "Continue the survey.");
    await expect.poll(async () => (await oxd.rpc("session/get", session)).queued.length).toBe(0);
    await send(oxd, "Review the expedition");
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
    await advance(info);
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
    const mounted = await headers.count();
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
    await expect.poll(() => headers.count()).toBeGreaterThan(mounted);
    await holds();
    image.resolve();
    const photo = region.getByRole("img", { name: "Attached image 1" });
    await expect.poll(() => photo.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await holds();
    await advance(info);
    await expect(update).toBeAttached();
    await expect(queue).not.toBeInViewport();
    await advance(info);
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
      .getByRole("button", { name: info.project.name === "desktop" ? "Close Image" : "Back", exact: true })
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
    await advance(info);
    await expect(region.getByText("Returning 60.", { exact: true })).toBeInViewport();
    await expect(jump).not.toBeAttached();
  });
});

test.describe("reasoning", () => {
  test.use({
    scene: {
      workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Notes", state: "parked", ago: 1 }] }],
      histories: { Aa1: [] },
    },
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring.
    claude: async ({}, use, info) =>
      use(
        claudeScript(
          info,
          `${deltas}
take(); think("A short thought.\\n  ")
step(); text("First impression."); think("[Continuing link]")
step(); think("\\n\\n[Continuing link]: https://example.com/\\n\\nExpanded detail.")
step(); think("\\n\\nMore arriving.")
step(); text("A reply follows.")
step(); think("a" * ${info.project.name === "phone" ? 50 : 85})
step(); text(${JSON.stringify(paragraphs("Before"))}); think(${JSON.stringify(`Long thought\n\n${paragraphs("Inside")}`)})
step(); think("\\n\\nStill expanding.")
step(); text(${JSON.stringify(paragraphs("After"))})`,
        ),
      ),
  });
  test("reasoning opens independently, survives finishing, and holds its place", async ({ page, oxd }, info) => {
    const phone = info.project.name === "phone";
    const original = page.viewportSize()!;
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    await send(oxd, "Think it through.");
    const reasoning = (summary: string) => transcript.getByRole("article", { name: summary, exact: true });
    const button = (summary: string) => reasoning(summary).getByRole("button", { name: "Reasoning" });
    await expect(reasoning("A short thought.").getByText("A short thought.")).toBeVisible();
    await expect(button("A short thought.")).toHaveCount(0);

    const summary = "[Continuing link]";
    await advance(info);
    await expect(reasoning(summary).getByText(summary, { exact: true })).toBeVisible();
    await expect(button(summary)).toHaveCount(0);
    await advance(info);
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
    await advance(info);
    await expect(reasoning(summary).getByText("More arriving.")).toBeVisible();
    await advance(info);
    await expect(transcript.getByText("A reply follows.")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(reasoning(summary).getByText("More arriving.")).toBeVisible();
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(reasoning(summary).getByText("More arriving.")).toHaveCount(0);

    await page.setViewportSize({ ...original, width: phone ? 660 : 1440 });
    const wide = "a".repeat(phone ? 50 : 85);
    await advance(info);
    await expect(reasoning(wide).getByText(wide, { exact: true })).toBeVisible();
    await expect(button(wide)).toHaveCount(0);
    await page.setViewportSize({ ...original, width: phone ? 402 : 760 });
    await expect(button(wide)).toHaveAttribute("aria-expanded", "false");
    await button(wide).click();
    await expect(button(wide)).toHaveAttribute("aria-expanded", "true");
    await expect(reasoning(wide).getByText(wide, { exact: true })).toBeVisible();
    await button(wide).click();
    await expect(button(wide)).toHaveAttribute("aria-expanded", "false");
    await page.setViewportSize({ ...original, width: phone ? 660 : 1440 });
    await expect(button(wide)).toHaveCount(0);
    await page.setViewportSize(original);

    await advance(info);
    const long = button("Long thought");
    const jump = page.getByRole("button", { name: "Scroll to Bottom" });
    await expect(long).toBeInViewport();
    await expect(jump).toHaveCount(0);
    const lastBox = (await long.boundingBox())!;
    const lastPoint = { x: lastBox.x + lastBox.width / 2, y: lastBox.y + lastBox.height / 2 };
    await page.mouse.click(lastPoint.x, lastPoint.y);
    await expect(jump).toBeInViewport();
    await advance(info);
    await expect(transcript.getByText("Still expanding.")).toBeAttached();
    await expect
      .poll(() => long.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), lastPoint))
      .toBe(true);
    await long.click();
    await expect(jump).toHaveCount(0);
    await advance(info);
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
});

test.describe("tools", () => {
  const command = "printf '<literal>  command'\n  pwd\n";
  const output = `  <strong>literal</strong>\n${"abc ".repeat(48)}very-last-suffix\n`;
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [{ id: "Aa1", label: "Tools", state: "parked", permission_mode: "manual", ago: 1 }],
        },
      ],
      histories: {
        Aa1: [
          { type: "prompt", text: "Inspect the notes." },
          { type: "call", tool: "view_image", input: { path: "notes.png" }, result: "Done", images: ["wide"] },
          { type: "call", tool: "Glob", input: { path: ".", pattern: "*.txt" }, result: "" },
          { type: "call", tool: "Read", input: { file_path: "notes.md" }, result: "<notes>\n  Read result" },
        ],
      },
      images: { wide: { size: "480x300", fill: "gradient:#5ac8fa-#007aff" } },
    },
    claude: scripted(`${toolCalls}
take()
args = {"command":${JSON.stringify(command)}, "description":"Inspect command"}
tool_use("shell", "Bash", args)
emit({"type":"control_request", "request_id":"inspect", "request":{"subtype":"can_use_tool", "tool_name":"Bash", "tool_use_id":"shell", "input":args}})
receive()
emit({"type":"system", "subtype":"session_state_changed", "state":"running"})
step(); result("shell", ${JSON.stringify(output)}, True)
step()
tool_use("absolute-read", "Read", {"file_path":os.path.join(os.getcwd(), "src/deep/notes.md")})
result("absolute-read", "Read from the session folder")
tool_use("edit", "Edit", {"file_path":"notes.md"})
stop = receive()
assert stop["request"]["subtype"] == "interrupt"
emit({"type":"result", "subtype":"error_during_execution", "is_error":True, "terminal_reason":"aborted_streaming"})
step(); emit({"type":"system", "subtype":"session_state_changed", "state":"idle"})`),
  });
  test("keeps a call in one row through approval, output and stopping", async ({ page, oxd }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    await send(oxd, "Run inspection.");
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
      .getByRole("button", { name: info.project.name === "desktop" ? "Close Image" : "Back", exact: true })
      .click();
    await expect(photo).toBeVisible();
    const read = transcript.getByRole("article", { name: "Read: notes.md" });
    await expect(read.getByText("Read", { exact: true })).toBeVisible();
    await expect(read.getByText("notes.md")).toBeVisible();
    await expect(read.getByRole("img", { name: "done" })).toBeVisible();
    const readToggle = read.getByRole("button", { name: "Read: notes.md (done)" });
    const readOutput = read.getByRole("region", { name: "Tool output" });
    await expect(readToggle).toHaveAttribute("aria-expanded", "false");
    await expect(readOutput).toHaveCount(0);
    await readToggle.click();
    await expect(readToggle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => readOutput.textContent()).toBe("<notes>\n  Read result");
    await readToggle.click();
    await expect(readOutput).toHaveCount(0);
    const glob = transcript.getByRole("article", { name: "Glob: *.txt" });
    await expect(glob).toBeVisible();
    await expect(glob.getByRole("button")).toHaveCount(0);
    const shell = transcript.getByRole("article", { name: "Bash: Inspect command" });
    const toggle = shell.getByRole("button");
    const working = transcript.getByRole("progressbar", { name: "Working" });
    await expect(working).not.toBeAttached();
    await expect(shell.getByText("Bash", { exact: true })).toBeVisible();
    await expect(shell.getByRole("img", { name: "waiting" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Run a command?" })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const selectionStart = (await shell.getByText("Inspect command").boundingBox())!;
    // Mobile WebKit's mouse emulation cannot start selection inside a native button.
    const start =
      info.project.name === "phone" ? glob.getByText("Glob", { exact: true }) : read.getByText("Read", { exact: true });
    await expect(start).toBeInViewport();
    const selectionEnd = (await start.boundingBox())!;
    await page.mouse.move(selectionEnd.x + 1, selectionEnd.y + selectionEnd.height / 2);
    await page.mouse.down();
    await page.mouse.move(selectionStart.x + selectionStart.width - 1, selectionStart.y + selectionStart.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toMatch(/Read.*notes\.md.*Bash.*Inspect command/s);
    await expect(readToggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    if (info.project.name === "desktop") {
      await page.getByRole("heading", { name: "Run a command?" }).click();
      const box = selectionStart;
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim())).toBe("Inspect command");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
    }
    await page.screenshot({ path: info.outputPath("tools-waiting.png") });
    const { approvals } = await oxd.rpc("session/get", session);
    await oxd.rpc("session/approve", {
      ...session,
      request_id: approvals[0].request_id,
      response: { behavior: "allow", updatedInput: { command, description: "Inspect command" } },
    });
    await expect(page.getByRole("form", { name: "Permission request" })).toHaveCount(0);
    await expect(shell.getByRole("img", { name: "running" })).toBeVisible();
    await expect(working).not.toBeAttached();
    await page.screenshot({ path: info.outputPath("tools-running.png") });
    await shell.getByText("Inspect command").click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(shell.getByText(command)).toBeVisible();
    await expect(shell.getByRole("region", { name: "Command output" })).toHaveCount(0);
    await advance(info);
    await expect(shell.getByRole("img", { name: "failed" })).toBeVisible();
    await expect(working).toBeVisible();
    await expect(working).toHaveText(/\ds$/);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(shell).toHaveCount(1);
    const region = shell.getByRole("region", { name: "Command output" });
    await expect.poll(() => region.textContent()).toBe(output);
    await expect(region.getByRole("strong")).toHaveCount(0);
    await advance(info);
    const path = "src/deep/notes.md";
    const absoluteRead = transcript.getByRole("article", { name: `Read: ${path}` });
    await expect(absoluteRead).toBeVisible();
    await expect
      .poll(() =>
        absoluteRead.getByText(path, { exact: true }).evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = window.getSelection()!;
          selection.removeAllRanges();
          selection.addRange(range);
          const clipboardData = new DataTransfer();
          range.startContainer.dispatchEvent(
            new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }),
          );
          selection.removeAllRanges();
          return clipboardData.getData("text/plain");
        }),
      )
      .toBe(path);
    const edit = transcript.getByRole("article", { name: "Edit: notes.md" });
    await expect(edit.getByRole("img", { name: "running" })).toBeVisible();
    await expect(working).not.toBeAttached();
    const stopping = oxd.rpc("session/interrupt", session);
    await expect(edit.getByRole("img", { name: "stopped" })).toBeVisible();
    await expect(working).toBeVisible();
    await advance(info);
    await stopping;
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
});

test.describe("detached shell completions", () => {
  const output = "  <b>literal output</b>\nSecond line\n";
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [{ id: "Aa1", label: "Preview", state: "parked", permission_mode: "yolo", ago: 1 }],
        },
      ],
      histories: { Aa1: [] },
    },
    claude: scripted(`
take()
command = tool("shell", {"command":"cat", "stdin":True, "background":True})
pid = json.loads(command["content"][0]["text"])["process_id"]
user = receive()
tool("shell_process", {"action":"write", "process_id":pid, "text":${JSON.stringify(output)}, "close_stdin":True})
step(); take(user); take()
tool("shell", {"command":"cat -u", "stdin":True, "background":True})
notice = receive()
stop = receive()
assert stop["request"]["subtype"] == "interrupt"
emit({"type":"command_lifecycle", "state":"cancelled", "command_uuid":notice["uuid"]})
emit({"type":"result", "subtype":"error_during_execution", "is_error":True, "terminal_reason":"aborted_streaming"})
emit({"type":"system", "subtype":"session_state_changed", "state":"idle"})`),
  });
  test("keeps queued detached completions collapsible on uptake and removes cancelled ones", async ({
    page,
    oxd,
  }, info) => {
    await page.goto("/#Aa1");
    const transcript = page.getByRole("region", { name: "Transcript" });
    await send(oxd, "Start collecting logs.");
    await expect.poll(async () => (await oxd.rpc("session/get", session)).processes.length).toBe(1);
    const processId = (await oxd.rpc("session/get", session)).processes[0].process_id;
    await send(oxd, "Keep watching");
    const command = "cat";
    const queue = transcript.getByRole("group", { name: "Queued input" });
    await expect(queue.getByText("Keep watching")).toBeVisible();
    const row = queue.getByRole("article", { name: `Shell completed: ${command}` });
    const toggle = row.getByRole("button", { name: `Shell completed: ${command} (Exit 0)` });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(row.getByRole("region", { name: "Command output" })).toHaveCount(0);
    await toggle.click();
    await expect.poll(() => row.getByRole("region", { name: "Command output" }).textContent()).toBe(output);
    await expect(row.getByText(processId, { exact: false })).toHaveCount(0);
    await advance(info);
    await expect(row).toHaveCount(0);
    const taken = transcript.getByRole("article", { name: `Shell completed: ${command}` });
    await expect(taken.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => taken.getByRole("region", { name: "Command output" }).textContent()).toBe(output);
    await expect(queue).toHaveCount(0);
    await expect
      .poll(async () => (await oxd.rpc("session/get", session)).processes.some((p) => p.command === "cat -u"))
      .toBe(true);
    const { processes } = await oxd.rpc("session/get", session);
    await oxd.rpc("session/stop_process", {
      ...session,
      process_id: processes.find((p) => p.command === "cat -u")!.process_id,
    });
    const stopped = queue.getByRole("button", { name: /Shell completed: cat -u \(Stopped/ });
    await expect(stopped).toBeVisible();
    await oxd.rpc("session/interrupt", session);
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
            {
              id: "Top",
              label: "Top level",
              state: "parked",
              permission_mode: "yolo",
              ago: 3,
              children: [
                {
                  id: "Aa1",
                  label: "Messages",
                  state: "parked",
                  permission_mode: "yolo",
                  ago: 1,
                  children: [{ id: "Bb2", label: "Recipient", state: "parked", ago: 2 }],
                },
              ],
            },
          ],
        },
      ],

      histories: {
        Aa1: [
          { type: "message", from: "parent-id", from_label: "Parent", text: wrapped },
          { type: "message", from: "Bb2", from_label: "Recipient", text: "Recorded without a sender name" },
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
            input: { name: "new-child", title: "New child", message: "Hello child" },
            result: "accepted",
          },
        ],
      },
    },
  });
  test.use({
    claude: scripted(`${toolCalls}
${deltas}
env = json.loads(sys.argv[sys.argv.index("--mcp-config") + 1])["mcpServers"]["ox"]["env"]
if env["OX_SESSION_ID"] == "Top":
    take()
    tool("send_message", {"to":"Aa1", "text":"Pending parent message"})
elif env["OX_SESSION_ID"] == "Bb2":
    take()
    tool("report_to_parent", {"text":"Queued summary\\n\\n**Full report**"})
    tool("report_to_parent", {"text":"Second report"})
    emit({"type":"result", "subtype":"success", "result":"Delivered"})
    emit({"type":"system", "subtype":"session_state_changed", "state":"idle"})
else:
    take(); text("Ready for attachments.")
    photo = receive()
    step(); take(photo)
    message = receive()
    step(); emit({"type":"command_lifecycle", "state":"cancelled", "command_uuid":message["uuid"]})
    args = {"to":"Bb2", "text":"Outbound summary\\n\\n**Full message**"}
    tool_use("send", "mcp__ox__send_message", args)
    step(); sent = tool("send_message", args); result("send", sent["content"][0]["text"], sent["isError"])
    step(); emit({"type":"result", "subtype":"success", "result":"Sent"})
    emit({"type":"system", "subtype":"session_state_changed", "state":"idle"})
    step()
    # Ox may batch Bb2's reports into fewer inputs; its final reply comes last.
    while True:
        prompt = receive(); take(prompt)
        if "Delivered" in json.dumps(prompt): break
    step(); args = {"to":"Bb2", "text":"Failed send\\nNot delivered"}
    tool_use("failed", "mcp__ox__send_message", args)
    failed = tool("send_message", args); result("failed", failed["content"][0]["text"], failed["isError"])
    step(); tool_use("stopped", "mcp__ox__send_message", {"to":"Bb2", "text":"Stopped send\\nNot delivered"})
    step(); print("<literal reason>", file=sys.stderr, flush=True); sys.exit(1)`),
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
    await expect(article("From: bb2").getByText("Recorded without a sender name")).toBeVisible();
    const created = article("To: new-child");
    await expect(created.getByText("Hello child")).toBeVisible();
    await expect(created.getByRole("region", { name: "Tool output" })).toHaveCount(0);
    await created.getByRole("button").click();
    await expect(created.getByRole("region", { name: "Tool output" })).toHaveText("accepted");
    await created.getByRole("button").click();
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
    await send(oxd, "Prepare attachments.");
    await expect(transcript.getByText("Ready for attachments.", { exact: true })).toBeVisible();
    await oxd.rpc("session/send", { ...session, text: "", images: [png, gif, png] });
    const queue = transcript.getByRole("group", { name: "Queued input" });
    const queuedImage = queue.getByRole("img", { name: "Attached image 1" });
    await expect(queuedImage).toBeVisible();
    await expect
      .poll(() => queuedImage.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
      .toBe(true);
    await oxd.rpc("session/send", { session_id: "Top", text: "Send a message to the child." });
    const pending = queue.getByRole("article", { name: "From: Top level" });
    await expect(pending).toHaveText(/Pending parent message/);
    await advance(info);
    await expect(queuedImage).toHaveCount(0);
    const takenImage = transcript.getByRole("img", { name: "Attached image 1" });
    await expect(takenImage).toHaveCount(1);
    await expect
      .poll(() => takenImage.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
      .toBe(true);

    await expect(pending).toBeVisible();
    await advance(info);
    await expect(transcript.getByText("Pending parent message", { exact: true })).toHaveCount(0);
    const running = article("Send message: Outbound summary");
    await expect(running.getByRole("img", { name: "running" })).toBeVisible();
    await expect(article("To: bb2")).toHaveCount(0);
    await advance(info);
    const sent = article("To: bb2");
    await expect(sent.getByText("Outbound summary")).toBeVisible();
    await expect(running).toHaveCount(0);
    await expect(sent.getByText("Full message")).toHaveCount(0);
    await sent.getByRole("button").click();
    await expect(sent.getByRole("strong")).toHaveText("Full message");
    await expect(sent.getByRole("region", { name: "Tool output" })).toHaveText(/^Accepted \S+ for Bb2\.$/);
    await expect.poll(async () => (await oxd.rpc("session/get", { session_id: "Bb2" })).state).toBe("idle");
    await advance(info);
    const queuedReport = queue.getByRole("article", { name: "From: bb2" }).filter({ hasText: "Queued summary" });
    await queuedReport.getByRole("button").click();
    await expect(queuedReport.getByRole("strong")).toHaveText("Full report");
    await page.screenshot({ path: info.outputPath("queued-input.png") });
    await advance(info);
    await expect(queue).toHaveCount(0);
    const takenReport = article("From: bb2").filter({ hasText: "Full report" });
    await expect(takenReport.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect(takenReport.getByRole("strong")).toHaveText("Full report");
    await expect(transcript.getByText("Second report")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("taken-input.png") });
    await oxd.rpc("session/destroy", { session_id: "Bb2" });
    const unnamed = article("To: Bb2");
    await expect(unnamed.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect(unnamed.getByRole("strong")).toHaveText("Full message");
    await advance(info);
    const failed = article("Send message: Failed send");
    await expect(failed.getByRole("img", { name: "failed" })).toBeVisible();
    const failedToggle = failed.getByRole("button");
    await expect(failedToggle).toHaveAttribute("aria-expanded", "false");
    await failedToggle.click();
    await expect(failed.getByRole("region", { name: "Tool output" })).toHaveText("session not found");
    await advance(info);
    const stopped = article("Send message: Stopped send");
    await expect(stopped.getByRole("img", { name: "running" })).toBeVisible();
    await advance(info);
    await expect(stopped.getByRole("img", { name: "stopped" })).toBeVisible();
    await expect(transcript.getByRole("img", { name: "Error" })).toBeVisible();
    await expect(transcript.getByText(/Claude exited:.*<literal reason>/s)).toBeVisible();
    await expect(article("From: other").getByText("Turn failed: Interrupted")).toBeVisible();
    await page.screenshot({ path: info.outputPath("exit-error.png") });
    await expect(stopped.getByRole("button")).toHaveCount(0);
    await expect(unnamed).toHaveCount(1);
    await expect(transcript.getByText("Not delivered")).toHaveCount(0);
  });
});
