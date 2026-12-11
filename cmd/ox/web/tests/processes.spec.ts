import { advance, claudeScript } from "./claude.ts";
import { disconnect, expect, reconnect, test } from "./oxd.ts";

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
  test("shows only active commands and stops the selected command", async ({ page, oxd }, info) => {
    const toggle = page.getByRole("button", { name: /Processes · \d+ running/ });
    await page.goto("/#b");
    await expect(page.getByRole("heading", { name: "Other", exact: true })).toBeVisible();
    await expect(toggle).toHaveCount(0);
    await page.goto("/#a");
    await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible();
    await expect(toggle).toHaveCount(0);
    const panel = page.getByRole("region", { name: "Shell processes" });
    await oxd.rpc("session/send", { session_id: "a", text: "Collect logs." });
    await expect(page.getByText("Logs ready.", { exact: true })).toBeVisible();
    const { processes } = await oxd.rpc("session/get", { session_id: "a" });
    const service = processes.find((p) => p.description === "Collect service logs")!;
    const worker = processes.find((p) => p.command === "cat")!;
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAccessibleName("Processes · 2 running");
    await toggle.click();
    if (phone()) {
      await expect(page).toHaveURL(/#a\/processes$/);
      await expect(page.getByRole("heading", { name: "Processes" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message" })).toBeHidden();
    } else {
      await expect(page.getByRole("complementary", { name: "Processes" })).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    }
    const stop = panel.getByRole("button", { name: `Stop process: ${service.description}`, exact: true });
    const other = panel.getByRole("button", { name: `Stop process: ${worker.command}`, exact: true });
    await expect(panel.getByText("Collect service logs", { exact: true })).toBeVisible();
    await expect(panel.getByText(serviceCommand, { exact: true })).toHaveAttribute("title", serviceCommand);
    await expect(panel.getByText("cat", { exact: true })).toHaveAttribute("title", "cat");
    await expect(panel.getByText("Running in background", { exact: true })).toHaveCount(0);
    await expect(panel.getByText("Running", { exact: true })).toHaveCount(0);
    await expect(panel.getByText("Check readiness")).toHaveCount(0);

    const request = page.waitForRequest(
      (r) => r.method() === "POST" && r.postDataJSON()?.method === "session/stop_process",
    );
    await stop.click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "a", process_id: service.process_id });
    const stopping = panel.getByRole("button", { name: `Stopping process: ${service.description}`, exact: true });
    await expect(stopping).toBeDisabled();
    await expect(stop).toHaveCount(0);
    await expect(other).toBeEnabled();
    if (!phone()) await expect(toggle).toHaveAccessibleName("Processes · 2 running");
    await expect(panel.getByText("Collect service logs", { exact: true })).toHaveCount(0);
    await expect(stopping).toHaveCount(0);
    if (phone()) {
      await page.getByRole("button", { name: "Back" }).click();
      await expect(page).toHaveURL(/#a$/);
    } else {
      await expect(toggle).toHaveAccessibleName("Processes · 1 running");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
    }
    await expect(other).toBeHidden();
    await expect(toggle).toHaveAccessibleName("Processes · 1 running");
    await toggle.click();
    await expect(other).toBeVisible();
    await oxd.rpc("session/stop_process", { session_id: "a", process_id: worker.process_id });
    await expect(panel).toHaveCount(0);
    if (phone()) {
      await expect(page.getByRole("heading", { name: "No Running Processes" })).toBeVisible();
      await page.getByRole("button", { name: "Back" }).click();
      await expect(page).toHaveURL(/#a$/);
    } else {
      await expect(page.getByRole("complementary", { name: "Processes" })).toHaveCount(0);
    }
    await expect(toggle).toHaveCount(0);
    await advance(info);
    await expect(toggle).toHaveAccessibleName("Processes · 1 running");
    await expect(panel).toHaveCount(0);
  });
});
test("retains the last inventory without offering Stop until reconnected", async ({ page, oxd }) => {
  await page.goto("/#a");
  await page.getByRole("button", { name: "Processes · 2 running" }).click();
  const stop = page.getByRole("button", { name: "Stop process: Collect service logs" });
  await expect(stop).toBeEnabled();
  await disconnect(page);
  await expect(stop).toBeDisabled();
  await expect(page.getByText("Collect service logs", { exact: true })).toBeVisible();
  const { processes } = await oxd.rpc("session/get", { session_id: "a" });
  await oxd.rpc("session/stop_process", {
    session_id: "a",
    process_id: processes.find((p) => p.description === "Collect worker logs")!.process_id,
  });
  await reconnect(page);
  await expect(stop).toBeEnabled();
  await expect(page.getByRole("button", { name: "Stop process: Collect worker logs" })).toHaveCount(0);
});

test("reports a refused stop without changing the process", async ({ page }) => {
  await page.goto("/#a");
  await page.getByRole("button", { name: "Processes · 2 running" }).click();
  const stop = page.getByRole("button", { name: "Stop process: Collect service logs" });
  await page.route(
    (url) => url.pathname === "/rpc",
    (route) => {
      const body = route.request().postDataJSON();
      if (body.method !== "session/stop_process") return route.continue();
      body.params.process_id = "missing";
      return route.continue({ postData: JSON.stringify(body) });
    },
  );
  await stop.click();
  await expect(page.getByRole("alertdialog", { name: "Can’t Stop Process" })).toContainText("unknown process_id");
  await page.getByRole("button", { name: "OK" }).click();
  await expect(stop).toBeEnabled();
});

test("dismisses processes without losing the chat draft", async ({ page }) => {
  await page.goto("/#a");
  const editor = page.getByRole("textbox", { name: "Message" });
  const toggle = page.getByRole("button", { name: "Processes · 2 running" });
  await editor.fill("next prompt");
  await toggle.click();
  const panel = page.getByRole("region", { name: "Shell processes" });
  await expect(panel).toBeVisible();
  if (phone()) {
    await page.reload();
    await expect(panel).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/#a$/);
  } else {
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
