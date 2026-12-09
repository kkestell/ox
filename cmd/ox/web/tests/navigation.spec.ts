import type { Page, Request } from "@playwright/test";
import { fileDirectory } from "./fileDirectory.ts";
import { expect, test } from "./oxd.ts";

test.use({
  scene: {
    directories: { Aa1: fileDirectory, Bb2: { files: { "": [] } } },
    histories: {
      Aa1: [{ type: "text", text: "# Alpha notes" }, { type: "done" }],
      Bb2: [{ type: "text", text: "# Beta notes" }, { type: "done" }],
    },
    workspaces: [
      {
        name: "atlas",
        ago: 60,
        sessions: [
          { id: "Aa1", label: "Alpha", state: "idle", ago: 10, worktree: true },
          { id: "Bb2", label: "Beta", state: "idle", ago: 5 },
        ],
      },
    ],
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
  expect(methods.toSorted()).toEqual(["harness/list", "session/get", "workspace/list"]);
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

test("shows busy, empty folders and local errors without blocking other files", async ({ page }) => {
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
  const names = ["empty", "missing", "src", "README.md"];
  await button(page, "empty").click();
  await expect(button(page, "empty")).toHaveAttribute("aria-expanded", "true");
  await expect(tree.getByRole("button")).toHaveText(names);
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
  test("shows the listing refusal and totals without inventing a branch or row", async ({ page }) => {
    await page.goto("/#Aa1/files");
    const tree = page.getByRole("region", { name: "File tree" });
    await expect(tree.getByText(/no such file or directory/)).toBeVisible();
    await expect(tree.getByText("−2")).toBeVisible();
    await expect(tree.getByRole("button")).toHaveCount(0);
  });
});

test.describe("desktop", () => {
  test.beforeEach(() => test.skip(isPhone(), "covers the desktop layout"));

  test("replaces one selected file with another and Back restores the chat", async ({ page }) => {
    await page.goto("/#Bb2");
    await expect(heading(page, "Beta")).toBeVisible();
    await page.goto("/#Aa1");
    await button(page, "Files").click();
    await expect(page.getByText("ox/alpha")).toBeVisible();
    await expect(page.getByText("+7", { exact: true })).toBeVisible();
    await expect(page.getByText("−3", { exact: true })).toBeVisible();
    await button(page, "src").click();
    const first = button(page, "rate #1.ts");
    await expect(first).toHaveAccessibleDescription("modified");
    await first.click();
    await expect(heading(page, "rate #1.ts")).toBeVisible();
    await expect(first).toHaveAttribute("aria-current", "page");
    await button(page, "second.ts").click();
    await expect(page).toHaveURL(/#Aa1\/files\/src\/second\.ts$/);
    await expect(page.getByRole("textbox", { name: "Message" })).toHaveCount(0);
    await button(page, "Files").click();
    await expect(heading(page, "second.ts")).toBeVisible();
    await button(page, "Files").click();
    await button(page, "Back").click();
    await expect(heading(page, "Alpha notes")).toBeVisible();
    await expect(button(page, "src")).toBeVisible();
    await page.goBack();
    await expect(heading(page, "Beta")).toBeVisible();
  });

  test("enables Files only with a session selected, closed at first", async ({ page }) => {
    await page.goto("/");
    await expect(heading(page, "No Session Selected")).toBeVisible();
    await expect(button(page, "Files")).toBeDisabled();

    await page.goto("/#Aa1");
    await expect(heading(page, "Alpha")).toBeVisible();
    await expect(button(page, "Files")).toBeEnabled();
    await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("complementary", { name: "Files" })).toHaveCount(0);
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
    const tail = (text: string) => oxd.notify("session/update", { session_id: "Aa1", type: "text_delta", text });
    await tail(Array.from({ length: 80 }, (_, i) => `Passage ${i + 1}.`).join("\n\n"));
    await expect(page.getByText("Passage 80.", { exact: true })).toBeInViewport();
    await transcript.press("Home");
    await expect(heading(page, "Alpha notes")).toBeInViewport();
    const jump = button(page, "Scroll to Bottom");
    await expect(jump).toBeInViewport();
    await button(page, "Files").click();
    await expect(heading(page, "Files")).toBeVisible();
    await expect(page).toHaveURL(/#Aa1\/files$/);

    await button(page, "src").click();
    await button(page, "rate #1.ts").click();
    await expect(page).toHaveURL(/#Aa1\/files\/src\/rate%20%231\.ts$/);
    await expect(heading(page, "rate #1.ts")).toBeVisible();
    await button(page, "Back").click();
    await expect(button(page, "src")).toHaveAttribute("aria-expanded", "true");
    await expect(button(page, "rate #1.ts")).toBeVisible();
    await page.goForward();
    await expect(heading(page, "rate #1.ts")).toBeVisible();
    await page.goBack();
    await expect(heading(page, "Files")).toBeVisible();
    await tail("\n\nArrived while away.");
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

    await tail(`\n\n${Array.from({ length: 40 }, (_, i) => `Hidden passage ${i + 1}.`).join("\n\n")}`);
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

    await page.goto("/#Bb2");
    await expect(heading(page, "Beta")).toBeVisible();
    await expect(heading(page, "README.md")).toHaveCount(0);
    await expect(heading(page, "Files")).toHaveCount(0);
  });
});
