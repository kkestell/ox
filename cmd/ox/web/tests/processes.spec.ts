import { expect, test } from "./oxd.ts";

const p = { command: "npm run dev", process_id: "server", state: "background", started_at: "2026-12-10T08:30:00Z" };
const second = { ...p, command: "cat", process_id: "reader", state: "waiting" };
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
test("manages only the selected command and shows queued completions as data", async ({ page, oxd }) => {
  await page.goto("/#a");
  const panel = page.getByRole("region", { name: "Shell processes" });
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect(panel).toBeHidden();
  const processes = async (rows: unknown[]) =>
    oxd.notify("session/update", { session_id: "a", type: "processes", processes: rows });
  await processes([p, second]);
  const toggle = panel.getByRole("button", { name: /Processes/ });
  await expect(toggle).toHaveAccessibleName("Processes · 2 running");
  await toggle.click();
  const stop = panel.getByRole("button", { name: "Stop process: npm run dev (server)" });
  const other = panel.getByRole("button", { name: "Stop process: cat (reader)" });
  await expect(stop).toBeEnabled();
  const request = page.waitForRequest(
    (r) => r.method() === "POST" && r.postDataJSON()?.method === "session/stop_process",
  );
  await stop.click();
  expect((await request).postDataJSON().params).toEqual({ session_id: "a", process_id: "server" });
  await expect(panel.getByText("Stopping · server")).toBeVisible();
  await expect(stop).toBeDisabled();
  await expect(other).toBeEnabled();
  await processes([{ ...p, state: "exited", exit_code: 0, stopped: true, finished_at: p.started_at }, second]);
  await expect(panel.getByText("Stopped · Exit 0 · server")).toBeVisible();
  await expect(stop).toHaveCount(0);
  await expect(toggle).toHaveAccessibleName("Processes · 1 running");
  await toggle.click();
  await expect(other).toBeHidden();
  const update = (params: Record<string, unknown>) => oxd.notify("session/update", { session_id: "a", ...params });
  await update({ type: "prompt_queued", message_id: "one", text: "Keep watching" });
  const completion = {
    message_id: "two",
    shell_completion: { command: "npm run dev", process_id: "server", exit_code: 0, output: "<b>done</b>" },
  };
  await update({ type: "prompt_queued", ...completion });
  const queue = page.getByRole("group", { name: "Queued input" });
  await expect(queue.getByText("Keep watching")).toBeVisible();
  await expect(queue.getByRole("article", { name: "Shell process server" }).getByText("<b>done</b>")).toBeVisible();
  await update({ type: "prompt", ...completion });
  await expect(queue.getByRole("article", { name: "Shell process server" })).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Shell process server" })).toBeVisible();
});
test("retains the last inventory without offering Stop until reconnected", async ({ page, oxd }) => {
  await page.goto("/#b");
  await page.getByRole("button", { name: "Processes · 1 running" }).click();
  const stop = page.getByRole("button", { name: "Stop process: npm run dev (server)" });
  await expect(stop).toBeEnabled();
  await oxd.stop();
  await expect(stop).toBeDisabled();
  await expect(page.getByText("Background · server")).toBeVisible();
  await oxd.start();
  await expect(stop).toBeEnabled();
});

test("reports a refused stop without changing the process", async ({ page }) => {
  await page.goto("/#b");
  await page.getByRole("button", { name: "Processes · 1 running" }).click();
  const stop = page.getByRole("button", { name: "Stop process: npm run dev (server)" });
  await stop.click();
  await expect(page.getByRole("alertdialog", { name: "Can’t Stop Process" })).toContainText("stop refused");
  await page.getByRole("button", { name: "OK" }).click();
  await expect(stop).toBeEnabled();
});
