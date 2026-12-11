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
test("shows only active commands and stops the selected command", async ({ page, oxd }) => {
  await page.goto("/#a");
  const panel = page.getByRole("region", { name: "Shell processes" });
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect(panel).toBeHidden();
  const processes = async (rows: unknown[]) =>
    oxd.notify("session/update", { session_id: "a", type: "processes", processes: rows });
  const finished = {
    ...p,
    command: "npm test",
    process_id: "test",
    state: "exited",
    exit_code: 0,
    finished_at: p.started_at,
  };
  await processes([p, second, finished]);
  const toggle = panel.getByRole("button", { name: /Processes/ });
  await expect(toggle).toHaveAccessibleName("Processes · 2 running");
  await toggle.click();
  const stop = panel.getByRole("button", { name: "Stop process: npm run dev", exact: true });
  const other = panel.getByRole("button", { name: "Stop process: cat", exact: true });
  await expect(panel.getByText("Running in background", { exact: true })).toBeVisible();
  await expect(panel.getByText("Running", { exact: true })).toBeVisible();
  await expect(panel.getByText("npm test")).toHaveCount(0);
  await expect(stop).toBeEnabled();
  const request = page.waitForRequest(
    (r) => r.method() === "POST" && r.postDataJSON()?.method === "session/stop_process",
  );
  await stop.click();
  expect((await request).postDataJSON().params).toEqual({ session_id: "a", process_id: "server" });
  await expect(panel.getByText("Stopping", { exact: true })).toBeVisible();
  await expect(stop).toBeDisabled();
  await expect(other).toBeEnabled();
  await expect(toggle).toHaveAccessibleName("Processes · 2 running");
  const exited = { ...p, state: "exited", exit_code: 0, stopped: true, finished_at: p.started_at };
  await processes([exited, second, finished]);
  await expect(panel.getByText("npm run dev", { exact: true })).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  await expect(toggle).toHaveAccessibleName("Processes · 1 running");
  await toggle.click();
  await expect(other).toBeHidden();
  await toggle.click();
  await expect(other).toBeVisible();
  await processes([exited, { ...second, state: "signaled", signal: 15, finished_at: second.started_at }, finished]);
  await expect(panel).toHaveCount(0);
});
test("retains the last inventory without offering Stop until reconnected", async ({ page, oxd }) => {
  await page.goto("/#b");
  await page.getByRole("button", { name: "Processes · 1 running" }).click();
  const stop = page.getByRole("button", { name: "Stop process: npm run dev" });
  await expect(stop).toBeEnabled();
  await oxd.stop();
  await expect(stop).toBeDisabled();
  await expect(page.getByText("Running in background", { exact: true })).toBeVisible();
  await oxd.start();
  await expect(stop).toBeEnabled();
});

test("reports a refused stop without changing the process", async ({ page }) => {
  await page.goto("/#b");
  await page.getByRole("button", { name: "Processes · 1 running" }).click();
  const stop = page.getByRole("button", { name: "Stop process: npm run dev" });
  await stop.click();
  await expect(page.getByRole("alertdialog", { name: "Can’t Stop Process" })).toContainText("stop refused");
  await page.getByRole("button", { name: "OK" }).click();
  await expect(stop).toBeEnabled();
});
