import type { Page, Request } from "@playwright/test";
import { fileDirectory } from "./fileDirectory.ts";
import { disconnect, expect, reconnect, test } from "./oxd.ts";
import { archivedToggle, showArchived } from "./sidebar.ts";

const workspaces = [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }];
test.use({ scene: { workspaces, directories: { Aa1: fileDirectory } } });

const rpcMethod = (request: Request): string | undefined =>
  request.method() === "POST" && new URL(request.url()).pathname === "/rpc" ? request.postDataJSON().method : undefined;

const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const sessions = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const connecting = (page: Page) => page.getByRole("status").filter({ hasText: "Connecting…" });
const isPhone = () => test.info().project.name !== "desktop";

test("a first connection that fails reads Can’t Connect to oxd until a reload connects", async ({ page }) => {
  await page.route("**/events", (route) => route.abort());
  await page.goto("/");
  await expect(heading(page, "Can’t Connect to oxd")).toBeVisible();
  if (isPhone()) {
    await expect(sessions(page)).toHaveCount(0);
    for (const [hash, title] of [
      ["#Aa1", "Ox"],
      ["#Aa1/files", "Files"],
      ["#Aa1/files/README.md", "README.md"],
    ]) {
      await page.goto(`/${hash}`);
      await expect(heading(page, title)).toBeVisible();
      await expect(heading(page, "Can’t Connect to oxd")).toBeVisible();
      await expect(button(page, "Reload")).toBeVisible();
    }
  } else await expect(sessions(page)).toHaveAttribute("aria-busy", "false");

  await page.unroute("**/events");
  const reloaded = page.waitForEvent("load");
  await button(page, "Reload").click();
  await reloaded;
  if (isPhone()) {
    await expect(heading(page, "README.md")).toBeVisible();
    await button(page, "Back").click();
    await expect(heading(page, "Files")).toBeVisible();
    await button(page, "Back").click();
    await expect(heading(page, "Alpha")).toBeVisible();
    await button(page, "Back").click();
    await expect(sessions(page)).toBeVisible();
  } else await expect(heading(page, "No Session Selected")).toBeVisible();
  await expect(sessions(page)).toHaveAttribute("aria-busy", "false");
  await expect(heading(page, "Can’t Connect to oxd")).toHaveCount(0);
});

test("a session load the relay cannot deliver reopens the stream and loads the session", async ({ page }) => {
  await page.goto("/");
  let refused = 0;
  await page.route("**/rpc?*", async (route) => {
    if (rpcMethod(route.request()) === "session/get" && !refused++)
      return route.fulfill({ status: 503, body: "unknown connection" });
    await route.continue();
  });
  const opened = page.waitForRequest((request) => new URL(request.url()).pathname === "/events");
  await sessions(page).getByRole("button", { name: "Alpha", exact: true }).click();
  await opened;
  await expect(heading(page, "Alpha")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  expect(refused).toBe(2);
});

test.describe(() => {
  test.use({
    scene: {
      workspaces,
      directories: { Aa1: fileDirectory },
      histories: {
        Aa1: [
          { type: "prompt", text: "Show the notes." },
          { type: "text", text: "# Session notes" },
          { type: "reasoning", text: "A thought\n\nReasoning survives refresh." },
          { type: "done" },
          ...Array.from({ length: 46 }, (_, i) => `## Entry ${i + 1}\n\nRecorded passage ${i + 1}.`).flatMap((text) => [
            { type: "prompt", text },
            { type: "done" },
          ]),
        ],
      },
    },
  });
  test("a dropped stream shows Connecting and reconnects with the page left in place", async ({ page, oxd }) => {
    await page.goto("/#Aa1");
    await expect(heading(page, "Alpha")).toBeVisible();
    const notes = heading(page, "Session notes");
    const reasoning = button(page, "Reasoning");
    const body = page.getByText("Reasoning survives refresh.", { exact: true });
    const transcript = page.getByRole("region", { name: "Transcript" });
    const tail = page.getByText("Recorded passage 46.", { exact: true });
    const jump = button(page, "Scroll to Bottom");
    await expect(tail).toBeInViewport();
    await expect(notes).not.toBeAttached();
    await transcript.press("Home");
    await expect(notes).toBeAttached();
    await expect(transcript).toHaveAttribute("aria-busy", "false");
    // Home mounts older rows; start the reconnect check at the heading, not at a native scroll endpoint.
    await notes.scrollIntoViewIfNeeded();
    await expect(notes).toBeInViewport();
    await expect(jump).toBeInViewport();
    await reasoning.click();
    await expect(reasoning).toHaveAttribute("aria-expanded", "true");
    await expect(body).toBeVisible();
    const outsideReply = transcript.getByText("You said: Notes from another client.", { exact: true });
    const editor = page.getByRole("textbox", { name: "Message" });
    await editor.fill("Unsent field notes");
    const resize = page.getByRole("separator", { name: "Resize Inspector" });
    let width = "";
    if (!isPhone()) {
      await button(page, "atlas").click();
      await expect(button(page, "atlas")).toHaveAttribute("aria-expanded", "false");
      await showArchived(page);
      await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "true");
      await button(page, "src").click();
      await expect(button(page, "rate #1.ts")).toBeVisible();
      await expect(button(page, "rate #1.ts")).toHaveAccessibleDescription(/^(added|modified)$/);
      await expect(resize).toHaveAttribute("aria-valuenow", /\d/);
      const start = await resize.getAttribute("aria-valuenow");
      await resize.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(resize).not.toHaveAttribute("aria-valuenow", start!);
      width = (await resize.getAttribute("aria-valuenow"))!;
    }

    await disconnect(page);
    await expect(connecting(page)).toBeVisible();
    await expect(heading(page, "Alpha")).toBeVisible();
    await oxd.rpc("session/send", { session_id: "Aa1", text: "Notes from another client." });
    await expect.poll(async () => (await oxd.rpc("session/get", { session_id: "Aa1" })).state).toBe("idle");

    if (!isPhone()) {
      await expect(button(page, "rate #1.ts")).toBeVisible();
      await expect(button(page, "rate #1.ts")).toHaveAccessibleDescription(/^(added|modified)$/);
    }
    const gate = Promise.withResolvers<void>();
    await page.route("**/rpc?*", async (route) => {
      if (["session/get", "session/list_folder", "session/list_changes"].includes(rpcMethod(route.request()) ?? ""))
        await gate.promise;
      await route.continue();
    });
    const requested = page.waitForRequest((request) => rpcMethod(request) === "session/get");
    await reconnect(page);
    await requested;
    await expect(notes).toBeInViewport();
    await expect(jump).toBeInViewport();
    await expect(tail).not.toBeInViewport();
    await expect(outsideReply).toHaveCount(0);
    await expect(reasoning).toHaveAttribute("aria-expanded", "true");
    await expect(body).toBeVisible();
    gate.resolve();
    await expect(outsideReply).toBeAttached();
    await expect(outsideReply).not.toBeInViewport();
    await expect(editor).toHaveValue("Unsent field notes");
    await expect(notes).toBeInViewport();
    await expect(jump).toBeInViewport();
    await expect(tail).not.toBeInViewport();
    await expect(reasoning).toHaveAttribute("aria-expanded", "true");
    await expect(body).toBeVisible();
    await expect(connecting(page)).toHaveCount(0);
    await expect(heading(page, "Alpha")).toBeVisible();
    if (isPhone()) {
      await expect(button(page, "Back")).toBeVisible();
      await expect(button(page, "Session Actions")).toBeVisible();
      await expect(button(page, "Files")).toBeEnabled();
    } else {
      await expect(archivedToggle(page)).toHaveAttribute("aria-pressed", "true");
      await showArchived(page, false);
      await expect(button(page, "atlas")).toHaveAttribute("aria-expanded", "false");
      await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "true");
      await expect(resize).toHaveAttribute("aria-valuenow", width);
      await expect(button(page, "src")).toHaveAttribute("aria-expanded", "true");
      await expect(button(page, "rate #1.ts")).toBeVisible();
      await expect(button(page, "rate #1.ts")).toHaveAccessibleDescription(/^(added|modified)$/);
    }
  });
});

test("a phone file stays selected on reconnect above the expanded tree", async ({ page }) => {
  test.skip(!isPhone(), "covers the phone stack");
  await page.goto("/#Aa1/files");
  await button(page, "src").click();
  await button(page, "rate #1.ts").click();
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview).toHaveText("const firstRate = 1;");
  await disconnect(page);
  await expect(connecting(page)).toBeVisible();
  await expect(heading(page, "rate #1.ts")).toBeVisible();
  await expect(preview).toHaveText("const firstRate = 1;");
  const read = page.waitForRequest(
    (request) => rpcMethod(request) === "session/read_file" && request.postDataJSON().params.path === "src/rate #1.ts",
  );
  const child = page.waitForRequest(
    (request) => rpcMethod(request) === "session/list_folder" && request.postDataJSON().params.path === "src",
  );
  await reconnect(page);
  await child;
  await read;
  await expect(preview).toHaveText("const firstRate = 1;");
  await expect(connecting(page)).toHaveCount(0);
  await expect(heading(page, "rate #1.ts")).toBeVisible();
  await button(page, "Back").click();
  await expect(button(page, "src")).toHaveAttribute("aria-expanded", "true");
  await expect(button(page, "rate #1.ts")).toBeVisible();
});

test("a desktop preview stays open on reconnect with the inspector closed", async ({ page }) => {
  test.skip(isPhone(), "covers the desktop inspector");
  await page.goto("/#Aa1/files/src/second.ts");
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview).toContainText("const secondRate = 2;");
  await button(page, "Files").click();
  await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "false");
  const last = preview.getByText('"Last rate note"', { exact: true });
  await preview.press("End");
  await expect(last).toBeInViewport();
  await disconnect(page);
  await expect(connecting(page)).toBeVisible();
  await expect(last).toBeInViewport();
  const read = page.waitForRequest(
    (request) => rpcMethod(request) === "session/read_file" && request.postDataJSON().params.path === "src/second.ts",
  );
  await reconnect(page);
  await read;
  await expect(connecting(page)).toHaveCount(0);
  await expect(last).toBeInViewport();
  await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "false");
  await button(page, "Files").click();
  await expect(button(page, "second.ts")).toHaveAttribute("aria-current", "page");
});

test("Connecting shows once the link has been down for two seconds", async ({ page }) => {
  await page.clock.install();
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();

  const isStream = (request: Request) => new URL(request.url()).pathname === "/events";
  const failed = page.waitForEvent("requestfailed", isStream);
  await disconnect(page);
  await failed;
  const reopened = page.waitForRequest(isStream);
  await page.clock.runFor(1000);
  await reopened;
  await expect(connecting(page)).toHaveCount(0);
  await page.clock.runFor(1000);
  await expect(connecting(page)).toBeVisible();
  await expect(heading(page, "Alpha")).toBeVisible();
});

test("a link down for minutes keeps retrying and reconnects on its own", async ({ page }) => {
  await page.clock.install();
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();

  await disconnect(page);
  await expect(connecting(page)).toBeVisible();
  await page.clock.fastForward("05:00");
  await expect(connecting(page)).toBeVisible();
  await expect(button(page, "Reload")).toHaveCount(0);

  const listed = page.waitForRequest((request) => rpcMethod(request) === "workspace/list");
  await page.unroute("**/events");
  await page.clock.fastForward("00:30");
  await listed;
  await expect(connecting(page)).toHaveCount(0);
  await expect(heading(page, "Alpha")).toBeVisible();
});

test("returning to a hidden page opens a fresh stream and reloads what shows", async ({ page }) => {
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();

  const reopened = Promise.all([
    page.waitForRequest((request) => new URL(request.url()).pathname === "/events"),
    page.waitForRequest((request) => rpcMethod(request) === "workspace/list"),
  ]);
  await page.evaluate(() => {
    for (const state of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  await reopened;
  await expect(heading(page, "Alpha")).toBeVisible();
  await expect(connecting(page)).toHaveCount(0);
});
