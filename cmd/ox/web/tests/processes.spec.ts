import type { Page } from "@playwright/test";
import { advance, claudeScript } from "./claude.ts";
import { disconnect, expect, reconnect, test } from "./oxd.ts";
import { expectProcesses, openProcesses } from "./processes.ts";

test.use({
  scene: {
    workspaces: [
      {
        name: "atlas",
        ago: 60,
        sessions: [
          { id: "a", label: "Preview", state: "running", permission_mode: "yolo", example_processes: true, ago: 1 },
          { id: "b", label: "Other", state: "parked", ago: 2 },
        ],
      },
    ],
  },
});
const phone = () => test.info().project.name === "phone";
const panel = (page: Page) => page.getByRole("region", { name: "Shell processes" });
// title is the button that titles a process row: its description, or its command.
const title = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true });
const status = (page: Page, name: string, label: string) =>
  panel(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name, exact: true }) })
    .getByRole("img", { name: label, exact: true });

// processMenu opens the menu of the process titled name with a right-click.
async function processMenu(page: Page, name: string) {
  await title(page, name).click({ button: "right" });
  const menu = page.getByRole("menu", { name, exact: true });
  await expect(menu).toBeVisible();
  return menu;
}
const serviceCommand = "trap '' TERM; printf ready > service-ready; exec cat";
test.describe("stopping a command", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [
            { id: "a", label: "Preview", state: "parked", permission_mode: "yolo", ago: 1 },
            { id: "b", label: "Other", state: "parked", ago: 2 },
          ],
        },
      ],
    },
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring.
    claude: async ({}, use, info) =>
      use(
        claudeScript(
          info,
          `
take()
os.mkfifo("service-ready")
tool("shell", {"command":${JSON.stringify(serviceCommand)}, "description":"Collect service logs", "stdin":True, "background":True})
with open("service-ready") as f:
    assert f.read() == "ready"
tool("shell", {"command":"cat", "stdin":True, "background":True})
tool("shell", {"command":"printf ready", "description":"Check readiness"})
emit({"type":"stream_event", "event":{"type":"content_block_delta", "delta":{"type":"text_delta", "text":"Logs ready."}}})
step(); tool("shell", {"command":"cat", "stdin":True, "background":True})`,
        ),
      ),
  });
  test("lists running commands before finished ones and stops one from its menu", async ({ page, oxd }, info) => {
    const toggle = page.getByRole("button", { name: /Processes · \d+ running/ });
    await page.goto("/#b");
    await expect(page.getByRole("heading", { name: "Other", exact: true })).toBeVisible();
    await openProcesses(page, 0);
    await expect(page.getByRole("heading", { name: "No Processes" })).toBeVisible();
    await page.goto("/#a");
    await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible();
    await expectProcesses(page, 0);
    await oxd.rpc("session/send", { session_id: "a", text: "Collect logs." });
    await expect(page.getByText("Logs ready.", { exact: true })).toBeVisible();
    const { processes } = await oxd.rpc("session/get", { session_id: "a" });
    const service = processes.find((p) => p.description === "Collect service logs")!;
    const worker = processes.find((p) => p.command === "cat")!;
    await expect(panel(page)).toBeHidden();
    await openProcesses(page, 2);
    if (phone()) {
      await expect(page).toHaveURL(/#a\/processes$/);
      await expect(page.getByRole("heading", { name: "Processes" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message" })).toBeHidden();
    } else {
      await expect(page.getByRole("complementary", { name: "Processes" })).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    }
    const titles = panel(page).getByRole("button");
    await expect(titles).toHaveText(["Collect service logs", "cat", "Check readiness"]);
    await expect(status(page, "Collect service logs", "Running")).toBeVisible();
    await expect(status(page, "cat", "Running")).toBeVisible();
    await expect(status(page, "Check readiness", "Exited")).toBeVisible();
    await expect(panel(page).getByRole("heading", { name: "Finished", exact: true })).toBeVisible();
    await expect(panel(page).getByText("Running in background", { exact: true })).toHaveCount(0);
    await expect(panel(page).getByText("Running", { exact: true })).toHaveCount(0);

    const serviceTitle = title(page, "Collect service logs");
    const fullCommand = panel(page).getByText(serviceCommand, { exact: true });
    await expect(serviceTitle).toHaveAttribute("aria-expanded", "false");
    await expect(fullCommand).toHaveCount(0);
    await serviceTitle.click();
    await expect(serviceTitle).toHaveAttribute("aria-expanded", "true");
    await expect(fullCommand).toBeVisible();
    await serviceTitle.click();
    await expect(fullCommand).toHaveCount(0);
    await title(page, "cat").click();
    await expect(title(page, "cat")).toHaveAttribute("aria-expanded", "true");

    const finished = await processMenu(page, "Check readiness");
    await expect(finished.getByRole("menuitem", { name: "Stop", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(finished).toHaveCount(0);

    // An open row stays open when its process finishes and moves under Finished.
    await serviceTitle.click();
    await expect(fullCommand).toBeVisible();
    const request = page.waitForRequest(
      (r) => r.method() === "POST" && r.postDataJSON()?.method === "session/stop_process",
    );
    const menu = await processMenu(page, "Collect service logs");
    await menu.getByRole("menuitem", { name: "Stop", exact: true }).click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "a", process_id: service.process_id });
    await expect(menu).toHaveCount(0);
    await processMenu(page, "Collect service logs");
    await expect(menu.getByRole("menuitem", { name: "Stopping…" })).toBeDisabled();
    await expect(status(page, "Collect service logs", "Stopping")).toBeVisible();
    if (!phone()) await expect(toggle).toHaveAccessibleName("Processes · 2 running");
    await expect(status(page, "Collect service logs", "Stopped")).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Stop", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(titles).toHaveText(["cat", "Collect service logs", "Check readiness"]);
    await expect(serviceTitle).toHaveAttribute("aria-expanded", "true");
    await expect(fullCommand).toBeVisible();
    const other = await processMenu(page, "cat");
    await expect(other.getByRole("menuitem", { name: "Stop", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
    if (phone()) {
      await page.getByRole("button", { name: "Back" }).click();
      await expect(page).toHaveURL(/#a$/);
    } else {
      await expectProcesses(page, 1);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
    }
    await expect(panel(page)).toBeHidden();
    await openProcesses(page, 1);
    await expect(status(page, "cat", "Running")).toBeVisible();
    await oxd.rpc("session/stop_process", { session_id: "a", process_id: worker.process_id });
    await expect(status(page, "cat", "Stopped")).toBeVisible();
    await expect(panel(page).getByRole("img", { name: "Running" })).toHaveCount(0);
    if (phone()) {
      await page.getByRole("button", { name: "Back" }).click();
      await expect(page).toHaveURL(/#a$/);
    } else {
      const idle = page.getByRole("button", { name: "Processes", exact: true });
      await expect(idle).toHaveAttribute("aria-pressed", "true");
      await expect(panel(page)).toBeVisible();
      await idle.click();
      await expect(page.getByRole("complementary", { name: "Processes" })).toHaveCount(0);
    }
    await expectProcesses(page, 0);
    await advance(info);
    await expectProcesses(page, 1);
    await expect(panel(page)).toHaveCount(0);
  });
});
for (const mode of ["live", "on reconnect"]) {
  test(`marks an unopened session at five seconds and clears it ${mode}`, async ({ page, oxd }) => {
    const { processes } = await oxd.rpc("session/get", { session_id: "a" });
    const active = processes.filter((p) => p.state === "background");
    const first = Math.min(...active.map((p) => Date.parse(p.started_at)));
    const gets: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.postDataJSON()?.method === "session/get")
        gets.push(r.postDataJSON().params.session_id);
    });
    await page.clock.install({ time: first - 60_000 });
    await page.goto("/");
    const row = page.getByRole("button", { name: "Preview", exact: true });
    const mark = page.getByRole("img", { name: "Has active shell commands" });
    await expect(row).toBeVisible();
    await page.clock.pauseAt(first);
    await page.clock.runFor(4_999);
    await expect(mark).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(mark).toBeVisible();
    await expect(row).toHaveAccessibleDescription("Running Has active shell commands");
    await page.clock.resume();
    if (mode === "on reconnect") {
      await disconnect(page);
      await expect(page.getByRole("status").filter({ hasText: "Connecting…" })).toBeVisible();
    }
    for (const p of active) await oxd.rpc("session/stop_process", { session_id: "a", process_id: p.process_id });
    if (mode === "on reconnect") {
      await expect
        .poll(async () =>
          (await oxd.rpc("session/get", { session_id: "a" })).processes.every((p) => "finished_at" in p),
        )
        .toBe(true);
      await expect(mark).toBeVisible();
      await reconnect(page);
    }
    await expect(mark).toHaveCount(0);
    await expect(row).toBeVisible();
    expect(gets).toEqual([]);
  });
}

test("retains the last inventory and disables Stop until reconnected", async ({ page, oxd }) => {
  await page.goto("/#a");
  await openProcesses(page, 2);
  const menu = await processMenu(page, "Collect service logs");
  const stop = menu.getByRole("menuitem", { name: "Stop", exact: true });
  await expect(stop).toBeEnabled();
  await disconnect(page);
  await expect(stop).toBeDisabled();
  await expect(title(page, "Collect service logs")).toBeVisible();
  const { processes } = await oxd.rpc("session/get", { session_id: "a" });
  await oxd.rpc("session/stop_process", {
    session_id: "a",
    process_id: processes.find((p) => p.description === "Collect worker logs")!.process_id,
  });
  await reconnect(page);
  await expect(stop).toBeEnabled();
  await expect(status(page, "Collect worker logs", "Stopped")).toBeVisible();
  if (phone()) await page.getByRole("button", { name: "Back" }).click();
  await expectProcesses(page, 1);
});

test("reports a refused stop without changing the process", async ({ page }) => {
  await page.goto("/#a");
  await openProcesses(page, 2);
  await page.route(
    (url) => url.pathname === "/rpc",
    (route) => {
      const body = route.request().postDataJSON();
      if (body.method !== "session/stop_process") return route.continue();
      body.params.process_id = "missing";
      return route.continue({ postData: JSON.stringify(body) });
    },
  );
  await (await processMenu(page, "Collect service logs")).getByRole("menuitem", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("alertdialog", { name: "Can’t Stop Process" })).toContainText("unknown process_id");
  await page.getByRole("button", { name: "OK" }).click();
  await expect(status(page, "Collect service logs", "Running")).toBeVisible();
  const menu = await processMenu(page, "Collect service logs");
  await expect(menu.getByRole("menuitem", { name: "Stop", exact: true })).toBeEnabled();
});

test("opens Processes immediately, delays the badge, and preserves the chat draft", async ({ page, oxd }) => {
  const { processes } = await oxd.rpc("session/get", { session_id: "a" });
  const starts = processes.filter((p) => p.state === "background").map((p) => Date.parse(p.started_at));
  const first = Math.min(...starts);
  const last = Math.max(...starts);
  await page.clock.install({ time: first - 60_000 });
  await page.goto("/#a");
  const editor = page.getByRole("textbox", { name: "Message" });
  const toggle = page.getByRole("button", { name: "Processes · 2 running" });
  await editor.fill("next prompt");
  await openProcesses(page, 0);
  await expect(status(page, "Collect service logs", "Running")).toBeVisible();
  await expect(status(page, "Collect worker logs", "Running")).toBeVisible();
  await expect(status(page, "Check readiness", "Exited")).toBeVisible();
  const panel = page.getByRole("region", { name: "Shell processes" });
  if (phone()) {
    await page.reload();
    await expect(panel).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/#a$/);
    // The panel can load before the workspace listing that supplies the chat header.
    // Advancing the clock can close the stream before that listing arrives.
    await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible();
  }
  await page.clock.pauseAt(first);
  await page.clock.runFor(4_999);
  await expectProcesses(page, 0);
  await page.clock.runFor(1);
  await expectProcesses(page, starts.filter((start) => start === first).length);
  if (last > first) await page.clock.runFor(last - first);
  await expectProcesses(page, 2);
  await page.clock.resume();
  if (!phone()) {
    const files = page.getByRole("button", { name: "Files", exact: true });
    const filePane = page.getByRole("complementary", { name: "Files" });
    await files.click();
    await expect(filePane).toBeVisible();
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(panel).toBeVisible();
    await expect(filePane).toHaveCount(0);
    await expect(files).toHaveAttribute("aria-pressed", "false");
    await editor.click();
    await expect(panel).toBeVisible();
    await toggle.click();
  }
  await expect(panel).toBeHidden();
  await expect(editor).toHaveValue("next prompt");
});
