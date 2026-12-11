import { execFileSync } from "node:child_process";
import { rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Request } from "@playwright/test";
import { fileDirectory } from "./fileDirectory.ts";
import { expect, test } from "./oxd.ts";
import { openSessionMenu, sessionActions } from "./sessionMenu.ts";
import { showArchived } from "./sidebar.ts";

const alphaNotes = [
  { type: "prompt", text: "Show the notes." },
  { type: "text", text: "# Alpha notes" },
  { type: "done" },
];

test.use({
  scene: {
    directories: { Aa1: fileDirectory },
    histories: {
      Aa1: alphaNotes,
      Bb2: [{ type: "prompt", text: "Show the notes." }, { type: "text", text: "# Beta notes" }, { type: "done" }],
    },
    workspaces: [
      {
        name: "atlas",
        ago: 60,
        sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10, worktree: true }],
      },
      {
        name: "beacon",
        ago: 65,
        sessions: [{ id: "Bb2", label: "Beta", state: "idle", ago: 5 }],
      },
    ],
    plain_folders: ["ws-beacon"],
  },
});

const rpcCall = (request: Request): { method: string; params: Record<string, unknown> } | undefined =>
  request.method() === "POST" && new URL(request.url()).pathname === "/rpc" ? request.postDataJSON() : undefined;

const sessionGet = (page: Page, id: string) =>
  page.waitForRequest((request) => {
    const call = rpcCall(request);
    return call?.method === "session/get" && call.params.session_id === id;
  });

const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const sessions = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const isPhone = () => test.info().project.name !== "desktop";

test("a load asks for the listing, the catalog, and only the selected session", async ({ page }) => {
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();

  const methods: string[] = [];
  page.on("request", (request) => {
    const call = rpcCall(request);
    if (call) methods.push(call.method);
  });
  const loaded = sessionGet(page, "Aa1");
  await page.reload();
  await loaded;
  await expect(heading(page, "Alpha")).toBeVisible();
  // The desktop opens the session on Files, so it lists the files too.
  const files = isPhone() ? [] : ["session/list_changes", "session/list_folder"];
  expect(methods.toSorted()).toEqual(["harness/list", "session/get", ...files, "workspace/list"]);
});

test("a URL naming another session loads and shows it", async ({ page }) => {
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();
  await expect(heading(page, "Alpha notes")).toBeVisible();
  const beta = sessionGet(page, "Bb2");
  await page.goto("/#Bb2");
  await beta;
  await expect(heading(page, "Beta")).toBeVisible();
  await page.getByRole("region", { name: "Transcript" }).press("PageDown");
  await expect(heading(page, "Beta notes")).toBeInViewport({ ratio: 1 });
  await expect(button(page, "Scroll to Bottom")).toHaveCount(0);
  await expect(heading(page, "Alpha notes")).toHaveCount(0);
});

test("a session oxd refuses reads Can’t Load Session with oxd's message", async ({ page }) => {
  await page.goto("/#Zz9missing0");
  await expect(heading(page, "Can’t Load Session")).toBeVisible();
  await expect(page.getByText("session not found")).toBeVisible();
});

test("a missing session's file link shows the session load error", async ({ page }) => {
  await page.goto("/#Zz9missing0/files/README.md");
  await expect(page).toHaveURL(/#Zz9missing0$/);
  await expect(heading(page, "Can’t Load Session")).toBeVisible();
  await expect(page.getByText("session not found")).toBeVisible();
  await expect(sessionActions(page)).toHaveCount(0);
  if (isPhone()) await expect(button(page, "Files")).toHaveCount(0);
  else await expect(button(page, "Files")).toBeDisabled();
});

test("shows busy, empty folders and local errors without blocking other files", async ({ page, oxd }) => {
  const gate = Promise.withResolvers<void>();
  await page.route("**/rpc?*", async (route) => {
    const call = rpcCall(route.request());
    if (call?.method === "session/list_folder" && !call.params.path) await gate.promise;
    if (call?.method === "session/list_changes") return route.fulfill({ status: 500, body: "git index is unreadable" });
    return route.continue();
  });
  await page.goto("/#Aa1/files");
  const tree = page.getByRole("region", { name: "File tree" });
  await expect(tree).toHaveAttribute("aria-busy", "true");
  await expect(tree.getByText("git index is unreadable")).toBeVisible();
  gate.resolve();
  await expect(tree).toHaveAttribute("aria-busy", "false");
  for (const name of ["docs", "empty", "missing", "src", "README.md"]) await expect(button(page, name)).toBeVisible();
  await button(page, "empty").click();
  await expect(button(page, "empty")).toHaveAttribute("aria-expanded", "true");
  await expect(tree.getByRole("button")).toHaveCount(5);
  rmdirSync(join(oxd.dir, "worktrees/Aa1/missing"));
  await button(page, "missing").click();
  await expect(tree.getByText(/missing: no such file or directory/)).toBeVisible();
  await button(page, "src").click();
  await expect(button(page, "rate #1.ts")).toBeVisible();
});

test("an empty non-repository omits Git without hiding the listing", async ({ page }) => {
  await page.goto("/#Bb2/files");
  const tree = page.getByRole("region", { name: "File tree" });
  await expect(tree).toHaveText("No Files");
});

test.describe("unlistable root and detached HEAD", () => {
  test.use({
    scene: {
      workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }],
      directories: { Aa1: { changes: { files: [{ path: "gone", status: "deleted", added: 0, removed: 2 }] } } },
    },
  });
  test("shows the listing refusal and totals without inventing a branch or row", async ({ page, oxd }) => {
    execFileSync("git", ["-C", join(oxd.dir, "Developer/atlas"), "switch", "--detach", "--quiet"]);
    await page.route("**/rpc?*", (route) => {
      const call = rpcCall(route.request());
      return call?.method === "session/list_folder" && call.params.path === ""
        ? route.fulfill({ status: 500, body: "folder is unreadable" })
        : route.continue();
    });
    await page.goto("/#Aa1/files");
    const tree = page.getByRole("region", { name: "File tree" });
    await expect(tree.getByText("folder is unreadable")).toBeVisible();
    await expect(tree.getByText("−2")).toBeAttached();
    await expect(tree.getByTitle("main", { exact: true })).toHaveCount(0);
    await expect(tree.getByRole("button")).toHaveCount(0);
  });
});

test("archiving the open session closes its file viewer and inspector", async ({ page, oxd }, info) => {
  await page.goto("/#Aa1/files/docs/README.md");
  await expect(page.getByRole("region", { name: "File preview" })).toHaveText("Linked notes");
  await oxd.rpc("session/archive", { session_id: "Bb2" });
  await expect(page).toHaveURL(/#Aa1\/files\/docs\/README.md$/);
  await oxd.rpc("session/archive", { session_id: "Aa1", discard_changes: true });
  await expect(page).toHaveURL((url) => url.hash === "");
  await expect(sessions(page)).toBeVisible();
  await expect(page.getByRole("region", { name: "File preview" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "File tree" })).toHaveCount(0);
  if (!isPhone()) await expect(heading(page, "No Session Selected")).toBeVisible();
  await page.screenshot({ path: info.outputPath("archive-deselected.png") });

  await showArchived(page);
  await sessions(page).getByRole("button", { name: "Alpha", exact: true }).click();
  await expect(heading(page, "Alpha notes")).toBeVisible();
  if (isPhone()) {
    await expect((await openSessionMenu(page)).getByRole("menuitem", { name: "Files" })).toBeDisabled();
    await button(page, "Close").click();
  } else await expect(button(page, "Files")).toBeDisabled();
  await page.goto("/#Aa1/files/docs/README.md");
  await expect(page).toHaveURL(/#Aa1$/);
  await expect(heading(page, "Alpha notes")).toBeVisible();
  await expect(page.getByRole("region", { name: "File tree" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("archive-history.png") });
});

test.describe("Markdown files", () => {
  test.use({
    scene: {
      workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }],
      histories: { Aa1: alphaNotes },
      directories: {
        Aa1: {
          file_contents: {
            "docs/metadata.md": "---\ncovers: >-\n  Setup steps\n---\n\n# Setup",
            "docs/guide.md": "# Guide\n\nSee [setup](setup.txt).",
            "docs/setup.txt": "Setup steps",
          },
        },
      },
    },
  });
  test("shows opening frontmatter as code above the Markdown body", async ({ page }) => {
    await page.goto("/#Aa1/files/docs/metadata.md");
    const preview = page.getByRole("region", { name: "File preview" });
    await expect(preview.getByRole("code")).toHaveText("---\ncovers: >-\n  Setup steps\n---");
    await expect(preview.getByRole("heading", { name: "Setup" })).toBeVisible();
    await expect(preview.getByRole("separator")).toHaveCount(0);
  });
  test("render, switch to source and back, and open relative links", async ({ page }, info) => {
    await page.goto("/#Aa1/files/docs/guide.md");
    const preview = page.getByRole("region", { name: "File preview" });
    await expect(preview.getByRole("heading", { name: "Guide" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("markdown-rendered.png") });

    await button(page, "Show Source").click();
    await expect(preview).toHaveText("# Guide\n\nSee [setup](setup.txt).");
    await expect(preview.getByRole("heading")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("markdown-source.png") });

    await page.evaluate(() => {
      location.hash = "#Aa1/files/docs/setup.txt";
    });
    await expect(preview).toHaveText("Setup steps");
    await expect(button(page, "Show Source")).toHaveCount(0);
    await expect(button(page, "Show Preview")).toHaveCount(0);
    await page.evaluate(() => {
      location.hash = "#Aa1/files/docs/guide.md";
    });
    await expect(preview).toHaveText("# Guide\n\nSee [setup](setup.txt).");

    await button(page, "Show Preview").click();
    await expect(preview.getByRole("heading", { name: "Guide" })).toBeVisible();
    await preview.getByRole("link", { name: "setup" }).click();
    await expect(page).toHaveURL(/#Aa1\/files\/docs\/setup\.txt$/);
    await expect(preview).toHaveText("Setup steps");
  });
});

test.describe("Markdown file fragments", () => {
  test.use({
    scene: {
      workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }],
      directories: {
        Aa1: {
          file_contents: {
            "docs/sections.md": `[Install](#install) [Missing](#missing)\n\n${"Notes.\n\n".repeat(50)}## Install`,
          },
        },
      },
    },
  });
  test("a fragment link in a Markdown file scrolls to its heading without changing the route", async ({ page }) => {
    await page.goto("/#Aa1/files/docs/sections.md");
    const preview = page.getByRole("region", { name: "File preview" });
    const install = preview.getByRole("heading", { name: "Install" });
    await expect(install).toBeAttached();
    await expect(install).not.toBeInViewport();
    const length = await page.evaluate(() => history.length);
    await preview.getByRole("link", { name: "Missing" }).click();
    await expect(page).toHaveURL(/#Aa1\/files\/docs\/sections\.md$/);
    await expect(install).not.toBeInViewport();
    await preview.getByRole("link", { name: "Install" }).click();
    await expect(install).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveURL(/#Aa1\/files\/docs\/sections\.md$/);
    expect(await page.evaluate(() => history.length)).toBe(length);
  });
});

test.describe("archived file links", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [{ id: "Aa1", label: "Alpha", state: "parked", ago: 10, archived: true, worktree: true }],
        },
      ],
      histories: { Aa1: alphaNotes },
    },
  });
  test("a cold file link to an archived session opens history without requesting files", async ({ page }) => {
    const methods: string[] = [];
    page.on("request", (request) => {
      const call = rpcCall(request);
      if (call) methods.push(call.method);
    });
    await page.goto("/#Aa1/files/docs/README.md");
    await expect(page).toHaveURL(/#Aa1$/);
    await expect(heading(page, "Alpha notes")).toBeVisible();
    if (isPhone()) {
      await expect((await openSessionMenu(page)).getByRole("menuitem", { name: "Files" })).toBeDisabled();
      await button(page, "Close").click();
    } else await expect(button(page, "Files")).toBeDisabled();
    expect(
      methods.filter((method) => ["session/list_folder", "session/list_changes", "session/read_file"].includes(method)),
    ).toEqual([]);
  });
});

test.describe("desktop", () => {
  test.beforeEach(() => test.skip(isPhone(), "covers the desktop layout"));

  test("opens files beside the chat and Close File closes the split", async ({ page, oxd }) => {
    await page.goto("/#Bb2");
    await expect(heading(page, "Beta")).toBeVisible();
    await page.goto("/#Aa1");
    await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "true");
    for (const text of ["ox/alpha", "+1", "−3"]) {
      await expect(page.getByText(text, { exact: true })).toBeAttached();
      await expect(page.getByText(text, { exact: true })).toBeHidden();
    }
    await button(page, "src").click();
    const first = button(page, "rate #1.ts");
    await expect(first).toHaveAccessibleDescription("modified");
    await first.click();
    await expect(heading(page, "rate #1.ts")).toBeVisible();
    const preview = page.getByRole("region", { name: "File preview" });
    await expect(preview).toHaveText("const firstRate = 1;");
    await expect(page.getByText(join(oxd.dir, "worktrees/Aa1/src"), { exact: true })).toBeVisible();
    await expect(first).toHaveAttribute("aria-current", "page");
    await button(page, "second.ts").click();
    await expect(page).toHaveURL(/#Aa1\/files\/src\/second\.ts$/);
    await expect(button(page, "second.ts")).toHaveAttribute("aria-current", "page");
    await expect(preview).toContainText("const secondRate = 2;");
    await expect(preview).not.toContainText("firstRate");
    await expect(heading(page, "Alpha notes")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    await button(page, "Files").click();
    await expect(heading(page, "second.ts")).toBeVisible();
    await expect(preview).toContainText("const secondRate = 2;");
    await button(page, "Files").click();
    await expect(button(page, "second.ts")).toHaveAttribute("aria-current", "page");
    await expect(preview).toContainText("const secondRate = 2;");
    await button(page, "Close File").click();
    await expect(page).toHaveURL(/#Aa1$/);
    await expect(preview).toHaveCount(0);
    await expect(heading(page, "second.ts")).toHaveCount(0);
    await expect(heading(page, "Alpha notes")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    await expect(button(page, "src")).toBeVisible();
    await page.goBack();
    await expect(heading(page, "Beta")).toBeVisible();
  });

  test("enables Files only with a session selected, open at first", async ({ page }) => {
    await page.goto("/");
    await expect(heading(page, "No Session Selected")).toBeVisible();
    await expect(button(page, "Files")).toBeDisabled();

    await page.goto("/#Aa1");
    await expect(heading(page, "Alpha")).toBeVisible();
    await expect(button(page, "Files")).toBeEnabled();
    await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("complementary", { name: "Files" })).toBeVisible();
  });
});

test.describe("phone", () => {
  test.beforeEach(() => test.skip(!isPhone(), "covers the phone layout"));

  test("pushes a session opened from the sidebar so Back and Forward traverse it", async ({ page }) => {
    await page.goto("/");
    await sessions(page).getByRole("button", { name: "Alpha", exact: true }).click();
    await expect(heading(page, "Alpha")).toBeVisible();
    await expect(page).toHaveURL(/#Aa1$/);

    await page.goBack();
    await expect(sessions(page)).toBeVisible();
    await expect(page).toHaveURL((url) => url.hash === "" && url.pathname === "/");

    await page.goForward();
    await expect(heading(page, "Alpha")).toBeVisible();
    await expect(page).toHaveURL(/#Aa1$/);

    await button(page, "Back").click();
    await expect(sessions(page)).toBeVisible();
    await expect(page).toHaveURL((url) => url.hash === "" && url.pathname === "/");
    await page.goForward();
    await expect(heading(page, "Alpha")).toBeVisible();
    await expect(page).toHaveURL(/#Aa1$/);
  });

  test("pushes Files as a history entry that Back pops", async ({ page, oxd }) => {
    await page.goto("/#Aa1");
    await expect(heading(page, "Alpha")).toBeVisible();
    await expect(button(page, "Back")).toBeVisible();
    await expect(sessions(page)).toBeHidden();
    const editor = page.getByRole("textbox", { name: "Message" });
    await editor.fill("Unsent notes");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const script = join(oxd.dir, "passages.ndjson");
    const tail = async (text: string) => {
      writeFileSync(script, `${JSON.stringify({ type: "text_delta", text })}\n`);
      await oxd.rpc("session/send", { session_id: "Aa1", text: `play 0 ${script}` });
      await expect.poll(async () => (await oxd.rpc("session/get", { session_id: "Aa1" })).state).toBe("idle");
    };
    await tail(Array.from({ length: 80 }, (_, i) => `Passage ${i + 1}.`).join("\n\n"));
    await expect(page.getByText("Passage 80.", { exact: true })).toBeInViewport();
    await transcript.press("Home");
    await expect(heading(page, "Alpha notes")).toBeInViewport();
    const jump = button(page, "Scroll to Bottom");
    await expect(jump).toBeInViewport();
    await (await openSessionMenu(page)).getByRole("menuitem", { name: "Files" }).click();
    await expect(heading(page, "Files")).toBeVisible();
    await expect(page).toHaveURL(/#Aa1\/files$/);

    await button(page, "src").click();
    await button(page, "rate #1.ts").click();
    await expect(page).toHaveURL(/#Aa1\/files\/src\/rate%20%231\.ts$/);
    await expect(heading(page, "rate #1.ts")).toBeVisible();
    const preview = page.getByRole("region", { name: "File preview" });
    await expect(preview).toHaveText("const firstRate = 1;");
    await expect(page.getByText(join(oxd.dir, "worktrees/Aa1/src"), { exact: true })).toBeVisible();
    await button(page, "Back").click();
    await expect(button(page, "src")).toHaveAttribute("aria-expanded", "true");
    await expect(button(page, "rate #1.ts")).toBeVisible();
    await page.goForward();
    await expect(heading(page, "rate #1.ts")).toBeVisible();
    await expect(preview).toHaveText("const firstRate = 1;");
    await page.goBack();
    await expect(heading(page, "Files")).toBeVisible();
    await tail("Arrived while away.");
    await page.goBack();
    await expect(editor).toHaveValue("Unsent notes");
    await expect(heading(page, "Alpha notes")).toBeInViewport();
    await expect(jump).toBeInViewport();
    await expect(page.getByText("Arrived while away.")).toBeAttached();
    await expect(page.getByText("Arrived while away.")).not.toBeInViewport();
    await jump.click();
    await expect(page.getByText("Arrived while away.")).toBeInViewport();
    await page.goForward();
    await expect(heading(page, "Files")).toBeVisible();

    await tail(Array.from({ length: 40 }, (_, i) => `Hidden passage ${i + 1}.`).join("\n\n"));
    await button(page, "Back").click();
    await expect(heading(page, "Alpha")).toBeVisible();
    await expect(page.getByText("Hidden passage 40.", { exact: true })).toBeInViewport();
    await expect(jump).toHaveCount(0);
    await page.goForward();
    await expect(heading(page, "Files")).toBeVisible();

    await button(page, "Back").click();
    await expect(heading(page, "Alpha")).toBeVisible();
    await button(page, "Back").click();
    await expect(sessions(page)).toBeVisible();
    await expect(page).toHaveURL((url) => url.hash === "" && url.pathname === "/");
  });

  test("Back from a linked file walks down the stack", async ({ page }) => {
    await page.goto("/#Aa1/files/docs/README.md");
    await expect(heading(page, "README.md")).toBeVisible();
    await expect(page.getByRole("region", { name: "File preview" })).toHaveText("Linked notes");

    await button(page, "Back").click();
    await expect(heading(page, "Files")).toBeVisible();
    await button(page, "Back").click();
    await expect(heading(page, "Alpha")).toBeVisible();
    await button(page, "Back").click();
    await expect(sessions(page)).toBeVisible();
  });

  test("a URL naming another session shows it and closes the file", async ({ page }) => {
    await page.goto("/#Aa1/files/docs/README.md");
    await expect(heading(page, "README.md")).toBeVisible();
    await expect(page.getByRole("region", { name: "File preview" })).toHaveText("Linked notes");

    await page.goto("/#Bb2");
    await expect(heading(page, "Beta")).toBeVisible();
    await expect(heading(page, "README.md")).toHaveCount(0);
    await expect(heading(page, "Files")).toHaveCount(0);
    await expect(page.getByText("Linked notes", { exact: true })).toHaveCount(0);
  });
});

test.describe("viewer states", () => {
  const markup = "<strong>literal</strong>\n# Not Markdown";
  const source = `const x = "<literal>";\n${"// A source line\n".repeat(150)}${" ".repeat(240)}"Far right token";\n"Last line";`;
  test.use({
    scene: {
      workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }],
      directories: {
        Aa1: {
          file_contents: { "empty.txt": "", "plain.txt": markup, "long.js": source },
          file_errors: { unreadable: "file is binary" },
          file_images: {
            "photo.png": { size: "640x480", fill: "gradient:#af52de-#5856d6" },
            "corrupt.png": { size: "2x2", fill: "xc:red", corrupt: true },
          },
        },
      },
    },
  });
  test("reads source, decodes raster images and isolates local failures", async ({ page }, info) => {
    const gate = Promise.withResolvers<void>();
    await page.route("**/rpc?*", async (route) => {
      const call = rpcCall(route.request());
      if (call?.method === "session/read_file" && call.params.path === "empty.txt") await gate.promise;
      await route.continue();
    });
    await page.goto("/#Aa1/files/empty.txt");
    const preview = page.getByRole("region", { name: "File preview" });
    await expect(preview).toHaveAttribute("aria-busy", "true");
    gate.resolve();
    await expect(preview).toHaveAttribute("aria-busy", "false");
    await expect(preview).toBeEmpty();
    const choose = async (name: string) => {
      if (isPhone()) await button(page, "Back").click();
      await button(page, name).click();
      await expect(heading(page, name)).toBeVisible();
    };
    await choose("plain.txt");
    await expect(preview).toHaveText(markup);
    await expect(preview.getByRole("strong")).toHaveCount(0);
    await choose("unreadable");
    await expect(heading(page, "Can’t Open File")).toBeVisible();
    await expect(preview.getByText("file is binary")).toBeVisible();
    await choose("photo.png");
    const photo = preview.getByRole("img", { name: "photo.png" });
    await expect(photo).toBeVisible();
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await page.screenshot({ path: info.outputPath("file-image.png") });
    await choose("corrupt.png");
    await expect(heading(page, "Can’t Open File")).toBeVisible();
    await expect(preview.getByText("Image could not be decoded")).toBeVisible();
    await choose("long.js");
    const literal = preview.getByText('"<literal>"', { exact: true });
    await expect(literal).toBeInViewport();
    await literal.selectText();
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('"<literal>"');
    await page.screenshot({ path: info.outputPath("file-source.png") });
    await preview.press("End");
    await expect(preview.getByText('"Last line"', { exact: true })).toBeInViewport();
    await preview.evaluate((el) => el.scrollTo({ left: el.scrollWidth, top: el.scrollHeight }));
    await expect(preview.getByText('"Far right token"', { exact: true })).toBeInViewport();
  });
});
