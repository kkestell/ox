import { expect, test } from "./oxd.ts";

const p = {
  command: "cd /Users/developer/worktree && npm run dev",
  description: "Start development server",
  process_id: "server",
  state: "background",
  started_at: "2026-12-10T08:30:00Z",
};
const second = {
  ...p,
  command: "npm run dev -- --host=127.0.0.1 --strictPort --mode development --config web/vite.config.ts",
  description: undefined,
  process_id: "reader",
  state: "waiting",
};
const workspaces = [
  {
    name: "atlas",
    ago: 60,
    sessions: [
      { id: "a", label: "Preview", state: "parked", paused: true, ago: 1 },
      { id: "b", label: "Other", state: "idle", ago: 2, processes: [p], stop_process_error: "stop refused" },
    ],
  },
];
test.use({ scene: { workspaces } });
const phone = () => test.info().project.name === "phone";
test("shows only active commands and stops the selected command", async ({ page, oxd }) => {
  await page.goto("/#a");
  const panel = page.getByRole("region", { name: "Shell processes" });
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect(panel).toBeHidden();
  const toggle = page.getByRole("button", { name: /Processes · \d+ running/ });
  await expect(toggle).toHaveCount(0);
  const processes = async (rows: unknown[]) =>
    oxd.notify("session/update", { session_id: "a", type: "processes", processes: rows });
  const finished = {
    ...p,
    command: "npm test",
    description: "Run tests",
    process_id: "test",
    state: "exited",
    exit_code: 0,
    finished_at: p.started_at,
  };
  await processes([p, second, finished]);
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
  const stop = panel.getByRole("button", { name: `Stop process: ${p.description}`, exact: true });
  const other = panel.getByRole("button", { name: `Stop process: ${second.command}`, exact: true });
  await expect(panel.getByText(p.description, { exact: true })).toBeVisible();
  await expect(panel.getByText(p.command, { exact: true })).toHaveAttribute("title", p.command);
  await expect(panel.getByText(second.command, { exact: true })).toHaveAttribute("title", second.command);
  await expect(panel.getByText("Running in background", { exact: true })).toHaveCount(0);
  await expect(panel.getByText("Running", { exact: true })).toHaveCount(0);
  await expect(panel.getByText(finished.description)).toHaveCount(0);
  await expect(stop).toBeEnabled();
  const request = page.waitForRequest(
    (r) => r.method() === "POST" && r.postDataJSON()?.method === "session/stop_process",
  );
  await stop.click();
  expect((await request).postDataJSON().params).toEqual({ session_id: "a", process_id: "server" });
  const stopping = panel.getByRole("button", { name: `Stopping process: ${p.description}`, exact: true });
  await expect(stopping).toBeDisabled();
  await expect(stop).toHaveCount(0);
  await expect(other).toBeEnabled();
  if (!phone()) await expect(toggle).toHaveAccessibleName("Processes · 2 running");
  const exited = { ...p, state: "exited", exit_code: 0, stopped: true, finished_at: p.started_at };
  await processes([exited, second, finished]);
  await expect(panel.getByText(p.description, { exact: true })).toHaveCount(0);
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
  await processes([exited, { ...second, state: "signaled", signal: 15, finished_at: second.started_at }, finished]);
  await expect(panel).toHaveCount(0);
  if (phone()) {
    await expect(page.getByRole("heading", { name: "No Running Processes" })).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page).toHaveURL(/#a$/);
  } else {
    await expect(page.getByRole("complementary", { name: "Processes" })).toHaveCount(0);
  }
  await expect(toggle).toHaveCount(0);
  await processes([second]);
  await expect(toggle).toHaveAccessibleName("Processes · 1 running");
  await expect(panel).toHaveCount(0);
});
test("retains the last inventory without offering Stop until reconnected", async ({ page, oxd }) => {
  await page.goto("/#b");
  await page.getByRole("button", { name: "Processes · 1 running" }).click();
  const stop = page.getByRole("button", { name: `Stop process: ${p.description}` });
  await expect(stop).toBeEnabled();
  await oxd.stop();
  await expect(stop).toBeDisabled();
  await expect(page.getByText(p.description, { exact: true })).toBeVisible();
  await oxd.start();
  await expect(stop).toBeEnabled();
});

test("reports a refused stop without changing the process", async ({ page }) => {
  await page.goto("/#b");
  await page.getByRole("button", { name: "Processes · 1 running" }).click();
  const stop = page.getByRole("button", { name: `Stop process: ${p.description}` });
  await stop.click();
  await expect(page.getByRole("alertdialog", { name: "Can’t Stop Process" })).toContainText("stop refused");
  await page.getByRole("button", { name: "OK" }).click();
  await expect(stop).toBeEnabled();
});

test("dismisses processes without losing the chat draft", async ({ page }) => {
  await page.goto("/#b");
  const editor = page.getByRole("textbox", { name: "Message" });
  const toggle = page.getByRole("button", { name: "Processes · 1 running" });
  await editor.fill("next prompt");
  await toggle.click();
  const panel = page.getByRole("region", { name: "Shell processes" });
  await expect(panel).toBeVisible();
  if (phone()) {
    await page.reload();
    await expect(panel).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/#b$/);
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
