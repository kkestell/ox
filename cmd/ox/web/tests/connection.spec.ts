import type { Page, Request } from "@playwright/test";
import { fileDirectory } from "./fileDirectory.ts";
import { expect, test } from "./oxd.ts";

const workspaces = [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }];
test.use({ scene: { workspaces, directories: { Aa1: fileDirectory } } });

const rpcMethod = (request: Request): string | undefined =>
  request.method() === "POST" && new URL(request.url()).pathname === "/rpc" ? request.postDataJSON().method : undefined;

const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const sessions = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const connecting = (page: Page) => page.getByRole("status").filter({ hasText: "Connecting…" });
const isPhone = () => test.info().project.name !== "desktop";

test("a first connection that fails reads Can’t Connect to oxd until a reload connects", async ({ page, oxd }) => {
  await oxd.stop();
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

  await oxd.start();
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

test.describe(() => {
  test.use({
    scene: {
      workspaces,
      directories: { Aa1: fileDirectory },
      histories: {
        Aa1: [
          { type: "text", text: "# Session notes" },
          { type: "reasoning", text: "A thought\n\nReasoning survives refresh." },
          ...Array.from({ length: 46 }, (_, i) => ({
            type: "prompt",
            text: `## Entry ${i + 1}\n\nRecorded passage ${i + 1}.`,
          })),
          { type: "done" },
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
    await transcript.press("Home");
    await expect(notes).toBeInViewport();
    await expect(jump).toBeInViewport();
    await reasoning.click();
    await expect(reasoning).toHaveAttribute("aria-expanded", "true");
    await expect(body).toBeVisible();
    await oxd.notify("session/update", { session_id: "Aa1", type: "text_delta", text: "Only before refresh" });
    const transient = page.getByText("Only before refresh", { exact: true });
    await expect(transient).toBeVisible();
    const editor = page.getByRole("textbox", { name: "Message" });
    await editor.fill("Unsent field notes");
    const resize = page.getByRole("separator", { name: "Resize Inspector" });
    let width = "";
    if (!isPhone()) {
      await button(page, "atlas").click();
      await expect(button(page, "atlas")).toHaveAttribute("aria-expanded", "false");
      await page.getByRole("radio", { name: "Archived" }).check();
      await button(page, "Files").click();
      await button(page, "src").click();
      await expect(button(page, "rate #1.ts")).toBeVisible();
      await expect(page.getByText("+7", { exact: true })).toBeVisible();
      await expect(resize).toHaveAttribute("aria-valuenow", /\d/);
      const start = await resize.getAttribute("aria-valuenow");
      await resize.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(resize).not.toHaveAttribute("aria-valuenow", start!);
      width = (await resize.getAttribute("aria-valuenow"))!;
    }

    await oxd.stop();
    await expect(connecting(page)).toBeVisible();
    await expect(heading(page, "Alpha")).toBeVisible();

    if (!isPhone()) {
      await expect(button(page, "rate #1.ts")).toBeVisible();
      await expect(page.getByText("+7", { exact: true })).toBeVisible();
    }
    const gate = Promise.withResolvers<void>();
    await page.route("**/rpc?*", async (route) => {
      if (["session/get", "session/list_folder", "session/list_changes"].includes(rpcMethod(route.request()) ?? ""))
        await gate.promise;
      await route.continue();
    });
    const requested = page.waitForRequest((request) => rpcMethod(request) === "session/get");
    await oxd.start();
    await requested;
    await expect(notes).toBeInViewport();
    await expect(jump).toBeInViewport();
    await expect(tail).not.toBeInViewport();
    await expect(transient).toBeVisible();
    await expect(reasoning).toHaveAttribute("aria-expanded", "true");
    await expect(body).toBeVisible();
    gate.resolve();
    await expect(transient).toHaveCount(0);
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
      await expect(button(page, "Files")).toBeVisible();
    } else {
      await expect(page.getByRole("radio", { name: "Archived" })).toBeChecked();
      await page.getByRole("radio", { name: "Workspaces" }).check();
      await expect(button(page, "atlas")).toHaveAttribute("aria-expanded", "false");
      await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "true");
      await expect(resize).toHaveAttribute("aria-valuenow", width);
      await expect(button(page, "src")).toHaveAttribute("aria-expanded", "true");
      await expect(button(page, "rate #1.ts")).toBeVisible();
      await expect(page.getByText("+7", { exact: true })).toBeVisible();
    }
  });
});

test("a phone file stays selected on reconnect above the expanded tree", async ({ page, oxd }) => {
  test.skip(!isPhone(), "covers the phone stack");
  await page.goto("/#Aa1/files");
  await button(page, "src").click();
  await button(page, "rate #1.ts").click();
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview).toHaveText("const firstRate = 1;");
  await oxd.stop();
  await expect(connecting(page)).toBeVisible();
  await expect(heading(page, "rate #1.ts")).toBeVisible();
  await expect(preview).toHaveText("const firstRate = 1;");
  const read = page.waitForRequest(
    (request) => rpcMethod(request) === "session/read_file" && request.postDataJSON().params.path === "src/rate #1.ts",
  );
  const child = page.waitForRequest(
    (request) => rpcMethod(request) === "session/list_folder" && request.postDataJSON().params.path === "src",
  );
  await oxd.start();
  await child;
  await read;
  await expect(preview).toHaveText("const firstRate = 1;");
  await expect(connecting(page)).toHaveCount(0);
  await expect(heading(page, "rate #1.ts")).toBeVisible();
  await button(page, "Back").click();
  await expect(button(page, "src")).toHaveAttribute("aria-expanded", "true");
  await expect(button(page, "rate #1.ts")).toBeVisible();
});

test("a desktop preview stays open on reconnect with the inspector closed", async ({ page, oxd }) => {
  test.skip(isPhone(), "covers the desktop inspector");
  await page.goto("/#Aa1/files/src/second.ts");
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview).toContainText("const secondRate = 2;");
  await button(page, "Files").click();
  await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "false");
  const last = preview.getByText('"Last rate note"', { exact: true });
  await preview.press("End");
  await expect(last).toBeInViewport();
  await oxd.stop();
  await expect(connecting(page)).toBeVisible();
  await expect(last).toBeInViewport();
  const read = page.waitForRequest(
    (request) => rpcMethod(request) === "session/read_file" && request.postDataJSON().params.path === "src/second.ts",
  );
  await oxd.start();
  await read;
  await expect(connecting(page)).toHaveCount(0);
  await expect(last).toBeInViewport();
  await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "false");
  await button(page, "Files").click();
  await expect(button(page, "second.ts")).toHaveAttribute("aria-current", "page");
});

test("Connecting shows once the link has been down for two seconds", async ({ page, oxd }) => {
  await page.clock.install();
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();

  const reopened = page.waitForRequest((request) => new URL(request.url()).pathname === "/events");
  await oxd.stop();
  await page.clock.runFor(1000);
  await reopened;
  await expect(connecting(page)).toHaveCount(0);
  await page.clock.runFor(1000);
  await expect(connecting(page)).toBeVisible();
  await expect(heading(page, "Alpha")).toBeVisible();
});

test("a link down for minutes keeps retrying and reconnects on its own", async ({ page, oxd }) => {
  await page.clock.install();
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();

  await oxd.stop();
  await expect(connecting(page)).toBeVisible();
  await page.clock.fastForward("05:00");
  await expect(connecting(page)).toBeVisible();
  await expect(button(page, "Reload")).toHaveCount(0);

  const listed = page.waitForRequest((request) => rpcMethod(request) === "workspace/list");
  await oxd.start();
  await page.clock.fastForward("00:30");
  await listed;
  await expect(connecting(page)).toHaveCount(0);
  await expect(heading(page, "Alpha")).toBeVisible();
});

test("returning to a hidden page opens a fresh stream and reloads what shows", async ({ page }) => {
  await page.goto("/#Aa1");
  await expect(heading(page, "Alpha")).toBeVisible();

  const reopened = page
    .waitForRequest((request) => new URL(request.url()).pathname === "/events")
    .then(() => page.waitForRequest((request) => rpcMethod(request) === "workspace/list"));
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
