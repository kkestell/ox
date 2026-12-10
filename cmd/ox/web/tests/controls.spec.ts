import type { Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

const phone = () => test.info().project.name !== "desktop";
const settings = (page: Page) => page.getByRole("button", { name: /^Model:/ });
const permissionMode = (page: Page) => page.getByRole("button", { name: /^Permission Mode:/ });
const picker = (page: Page) => page.getByRole("dialog", { name: "Model" });
const effortSlider = (page: Page) => picker(page).getByRole("slider", { name: "Effort" });
const editor = (page: Page) => page.getByRole("textbox", { name: "Message" });
const sent = (page: Page, method: string) =>
  page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/rpc" && r.postDataJSON().method === method,
  );
const chooseModel = async (page: Page, name: string) => {
  await settings(page).click();
  await picker(page)
    .getByRole("option", { name: new RegExp(`^${name},`) })
    .click();
  await page.keyboard.press("Escape");
};
const model = { model: "claude-opus-5-5", effort: "high", permission_mode: "auto" };

test.describe("session settings", () => {
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [
            { id: "a", label: "Alpha", state: "parked", ago: 1, ...model, accept_prompts: true },
            { id: "b", label: "Beta", state: "requires_action", ago: 2, ...model, accept_prompts: true },
          ],
        },
      ],
      approvals: { b: { tool: "Read", input: { file_path: "/notes" } } },
    },
  });

  test("selects one catalog setting at a time on a parked session", async ({ page, oxd }, info) => {
    await page.goto("/#a");
    await expect(settings(page)).toHaveText(/Opus 5.5/);
    await settings(page).click();
    const options = picker(page).getByRole("option");
    await expect(options).toHaveText(["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
    await expect(picker(page).getByRole("option", { name: "Opus 5.5, Claude Code" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "High");
    await page.screenshot({ path: info.outputPath("model-picker.png") });
    const request = sent(page, "session/configure");
    await picker(page).getByRole("option", { name: "Sonnet 5.5, Claude Code" }).click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "a", model: "claude-sonnet-5-5" });
    await expect(settings(page)).toHaveText(/Sonnet 5.5/);
    await expect(picker(page)).toBeVisible();
    const configures: unknown[] = [];
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/rpc" &&
        r.postDataJSON().method === "session/configure"
      )
        configures.push(r.postDataJSON().params);
    });
    // Effort steps sit where the thumb's centre lands: a half thumb inside each
    // end of the track.
    const box = (await effortSlider(page).boundingBox())!;
    const thumb = 16;
    const step = (index: number) => ({
      x: box.x + thumb / 2 + ((box.width - thumb) * index) / 4,
      y: box.y + box.height / 2,
    });
    await page.mouse.move(step(2).x, step(2).y);
    await page.mouse.down();
    await page.mouse.move(step(0).x, step(0).y, { steps: 5 });
    await page.mouse.move(step(1).x, step(1).y, { steps: 5 });
    await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "Medium");
    expect(configures).toEqual([]);
    const effort = sent(page, "session/configure");
    await page.mouse.up();
    expect((await effort).postDataJSON().params).toEqual({ session_id: "a", effort: "medium" });
    await expect(settings(page)).toHaveText(/Medium/);
    await page.mouse.move(step(1).x, step(1).y);
    await page.mouse.down();
    await page.mouse.move(step(4).x, step(4).y, { steps: 5 });
    await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "Max");
    await page.mouse.move(step(1).x, step(1).y, { steps: 5 });
    await page.mouse.up();
    await oxd.notify("session/configured", { session_id: "a", ...model, model: "claude-sonnet-5-5", effort: "low" });
    await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "Low");
    expect(configures).toEqual([{ session_id: "a", effort: "medium" }]);
    await page.mouse.move(step(0).x, step(0).y);
    await page.mouse.down();
    await page.mouse.move(step(2).x, step(2).y, { steps: 5 });
    const outside = sent(page, "session/configure");
    await page.mouse.move(step(2).x, box.y - 4 * thumb, { steps: 5 });
    await page.mouse.up();
    expect((await outside).postDataJSON().params).toEqual({ session_id: "a", effort: "high" });
    await expect(settings(page)).toHaveText(/High/);
    const key = sent(page, "session/configure");
    await effortSlider(page).focus();
    await page.keyboard.press("End");
    expect((await key).postDataJSON().params).toEqual({ session_id: "a", effort: "max" });
    await expect(settings(page)).toHaveText(/Max/);
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    if (!phone()) await expect(settings(page)).toBeFocused();
    await expect(permissionMode(page)).toHaveAccessibleName("Permission Mode: Auto");
    await permissionMode(page).click();
    await expect(page.getByRole("menuitemradio", { name: "Auto" })).toBeChecked();
    await page.screenshot({ path: info.outputPath("permission-menu.png") });
    const mode = sent(page, "session/configure");
    await page.getByRole("menuitemradio", { name: "Manual" }).click();
    expect((await mode).postDataJSON().params).toEqual({ session_id: "a", permission_mode: "manual" });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(permissionMode(page)).toHaveAccessibleName("Permission Mode: Manual");
    await permissionMode(page).click();
    await expect(page.getByRole("menuitemradio", { name: "Manual" })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("shows the server-held choice without locking a working prompt", async ({ page, oxd }, info) => {
    await page.goto("/#b");
    await editor(page).fill("keep this");
    await chooseModel(page, "Sonnet 5.5");
    await expect(settings(page)).toHaveText(/Sonnet 5.5/);
    await expect(page.getByRole("img", { name: "Settings pending" })).toBeVisible();
    await expect(settings(page)).toBeEnabled();
    await expect(editor(page)).toHaveValue("keep this");
    await page.screenshot({ path: info.outputPath("pending.png") });
    await chooseModel(page, "Opus 5.5");
    await expect(page.getByRole("img", { name: "Settings pending" })).toHaveCount(0);
    await chooseModel(page, "Sonnet 5.5");
    await expect(page.getByRole("img", { name: "Settings pending" })).toBeVisible();
    await expect(settings(page)).toBeEnabled();
    const request = sent(page, "session/queue_follow_up");
    await page.getByRole("button", { name: "Queue", exact: true }).click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "b", text: "keep this" });
    await oxd.notify("session/configured", { session_id: "b", ...model, model: "claude-sonnet-5-5" });
    await expect(page.getByRole("img", { name: "Settings pending" })).toHaveCount(0);
    await oxd.notify("session/configured", { session_id: "b", ...model, error: "change refused" });
    await expect(page.getByRole("alertdialog", { name: "Can’t Configure Session" })).toBeVisible();
    await page.getByRole("button", { name: "OK" }).click();
    await expect(settings(page)).toHaveText(/Opus 5.5/);
    await editor(page).fill("another message");
    await expect(page.getByRole("button", { name: "Queue", exact: true })).toBeEnabled();
  });

  test("a refused configure leaves the prompt and applied settings intact", async ({ page }) => {
    await page.goto("/#a");
    await editor(page).fill("unsent message");
    const gate = Promise.withResolvers<void>();
    await page.route("**/rpc?*", async (route) => {
      if (route.request().postDataJSON().method === "session/configure") {
        await gate.promise;
        await route.fulfill({ status: 400, body: "configuration refused" });
      } else await route.continue();
    });
    const request = sent(page, "session/configure");
    await chooseModel(page, "Sonnet 5.5");
    await request;
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await expect(settings(page)).toHaveText(/Opus 5.5/);
    gate.resolve();
    await expect(page.getByRole("alertdialog", { name: "Can’t Configure Session" })).toContainText(
      "configuration refused",
    );
    await page.getByRole("button", { name: "OK" }).click();
    await expect(send).toBeEnabled();
    await expect(editor(page)).toHaveValue("unsent message");
    await expect(settings(page)).toHaveText(/Opus 5.5/);
  });
});

test.describe("restricted catalog", () => {
  const longName = "A deliberately very long model display name used to prove that the Send control remains reachable";
  test.use({
    scene: {
      catalog: {
        harnesses: {
          pi: {
            skills: false,
            models: [
              { id: "long", name: longName, efforts: [{ id: "low", name: "Low" }] },
              { id: "none", name: "None", efforts: null },
              {
                id: "many",
                name: "Many",
                efforts: [
                  { id: "low", name: "Low" },
                  { id: "high", name: "High" },
                ],
              },
            ],
          },
        },
        commands: [],
        permission_modes: [{ id: "auto", name: "Auto" }],
        ox_tools: { server: "ox", names: [] },
        defaults: { harness: "pi", model: "long", effort: "low", permission_mode: "auto" },
      },
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [{ id: "a", label: "Alpha", harness: "pi", state: "parked", ago: 1, model: "unavailable" }],
        },
      ],
    },
  });
  test("missing models remain displayed; the effort slider shows only for a choice of efforts", async ({
    page,
    oxd,
  }, info) => {
    await page.goto("/#a");
    await expect(settings(page)).toHaveText(/unavailable/);
    await settings(page).click();
    await expect(picker(page).getByRole("option", { name: /^unavailable/ })).toHaveCount(0);
    await expect(picker(page).getByRole("option", { selected: true })).toHaveCount(0);
    await picker(page)
      .getByRole("option", { name: `${longName}, Pi` })
      .click();
    await page.keyboard.press("Escape");
    await expect(settings(page)).toHaveText(new RegExp(longName));
    await editor(page).fill("message");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport();
    await expect(permissionMode(page)).toBeInViewport();
    await page.screenshot({ path: info.outputPath("long-model.png") });
    await settings(page).click();
    await expect(effortSlider(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await chooseModel(page, "None");
    await expect(settings(page)).toHaveText(/None/);
    await settings(page).click();
    await expect(effortSlider(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await chooseModel(page, "Many");
    await expect(settings(page)).toHaveText(/Many/);
    await settings(page).click();
    await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "Low");
    await oxd.notify("session/configured", { session_id: "a", model: "none", effort: "", permission_mode: "auto" });
    await expect(settings(page)).toHaveText(/None/);
    await expect(effortSlider(page)).toHaveCount(0);
    await expect(picker(page)).toBeVisible();
  });
});

test.describe("command completion", () => {
  const skills = Array.from({ length: 8 }, (_, i) => ({
    name: `skill-${i}`,
    description: `Skill ${i}`,
    argument_hint: "<file>",
  }));
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [
            { id: "a", label: "Alpha", harness: "pi", state: "parked", ago: 1, accept_prompts: true },
            { id: "b", label: "Beta", harness: "ur", state: "parked", ago: 2, accept_prompts: true },
          ],
        },
      ],
      skills,
    },
  });
  test("filters, navigates and completes without sending", async ({ page }, info) => {
    await page.goto("/#a");
    const input = editor(page);
    const options = page.getByRole("option");
    await input.fill("/");
    await expect(options).toHaveCount(10);
    const last = page.getByRole("option", { name: /^\/skill-7/ });
    await expect(last).toContainText("<file>");
    await input.press("ArrowUp");
    await expect(last).toHaveAttribute("aria-selected", "true");
    await expect(last).toBeInViewport();
    await page.screenshot({ path: info.outputPath("commands.png") });
    await input.press("Tab");
    await expect(input).toHaveValue("/skill-7 ");
    await expect(input).toBeFocused();
    await input.fill("/CO");
    await expect(options).toHaveCount(1);
    await input.press("Enter");
    await expect(input).toHaveValue("/compact ");
    await input.fill("/skill-1");
    await page.getByRole("option", { name: /^\/skill-1/ }).click();
    await expect(input).toHaveValue("/skill-1 ");
    await expect(input).toBeFocused();
    const request = sent(page, "session/send");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "a", text: "/skill-1 " });
  });
  test("Ur offers only built-ins and does not request skills", async ({ page }) => {
    const calls: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === "/rpc") calls.push(r.postDataJSON().method);
    });
    await page.goto("/#b");
    await editor(page).fill("/");
    await expect(page.getByRole("option")).toHaveCount(2);
    await expect(page.getByRole("option", { name: /^\/clear/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /^\/compact/ })).toBeVisible();
    expect(calls).not.toContain("skill/list");
    await editor(page).fill("/unknown");
    await expect(page.getByRole("listbox", { name: "Commands" })).toHaveCount(0);
  });
  test("a skill read failure leaves built-ins usable and Tab dismisses an error-only menu", async ({ page }) => {
    await page.route("**/rpc?*", async (route) => {
      if (route.request().postDataJSON().method === "skill/list") {
        await route.fulfill({ status: 400, body: "skills unreadable" });
      } else await route.continue();
    });
    await page.goto("/#a");
    const input = editor(page);
    await input.fill("/");
    await expect(page.getByRole("alert")).toContainText("skills unreadable");
    await expect(page.getByRole("option", { name: /^\/clear/ })).toBeVisible();
    await input.fill("/missing");
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.press("Tab");
    await expect(input).not.toBeFocused();
    await expect(page.getByRole("listbox", { name: "Commands" })).toHaveCount(0);
    await input.fill("/compact");
    await input.press("Enter");
    await expect(input).toHaveValue("/compact ");
  });
  test("discarded skill replies cannot reopen completion", async ({ page }) => {
    const gate = Promise.withResolvers<void>();
    await page.route("**/rpc?*", async (route) => {
      if (route.request().postDataJSON().method === "skill/list") await gate.promise;
      await route.continue();
    });
    await page.goto("/#a");
    const request = sent(page, "skill/list");
    await editor(page).fill("/");
    await request;
    await expect(page.getByRole("option")).toHaveCount(2);
    await editor(page).fill("not a command");
    const response = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.request().postDataJSON().method === "skill/list",
    );
    gate.resolve();
    await response;
    await expect(page.getByRole("listbox", { name: "Commands" })).toHaveCount(0);
    await expect(editor(page)).toHaveValue("not a command");
  });
});

const meter = (page: Page) => page.getByRole("button", { name: "Context and usage" });

test.describe("context and usage", () => {
  test.use({
    colorScheme: "dark",
    timezoneId: "UTC",
    scene: {
      workspaces: [
        { name: "atlas", ago: 60, sessions: [{ id: "a", label: "Alpha", state: "parked", ago: 1, ...model }] },
      ],
    },
  });
  const now = Date.parse("2026-12-07T12:00:00Z");
  const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: now });
    await page.goto("/#a");
    await expect(editor(page)).toBeEditable();
  });
  test("shows and clears live readings and updates the open picker on a minute tick", async ({ page, oxd }, info) => {
    await expect(meter(page)).toHaveCount(0);
    await oxd.notify("session/update", {
      session_id: "a",
      type: "usage",
      time: iso(-1),
      usage: [
        { interval_seconds: 18000, used_percent: 62, resets_at: iso(134.5) },
        { interval_seconds: 604800, used_percent: 31, resets_at: "2026-12-10T09:00:00Z" },
      ],
    });
    await oxd.notify("session/update", {
      session_id: "a",
      type: "context",
      context: { tokens: 84200, window: 200000 },
    });
    await expect(meter(page)).toHaveText("42%");
    await page.screenshot({ path: info.outputPath("meter.png") });
    await meter(page).click();
    const dialog = page.getByRole("dialog", { name: phone() ? "Session" : "Context and usage" });
    for (const text of [
      "42%",
      "84.2k / 200k tokens",
      "5-hour",
      "62%",
      "ahead of pace · resets in 2h 14m",
      "Weekly",
      "31%",
      "behind pace · resets Thu 09:00",
      "│ = even pace · updated 1 min ago",
    ]) {
      await expect(dialog.getByText(text, { exact: true })).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath("meter-open.png") });
    await page.clock.fastForward(60_000);
    await expect(dialog).toContainText("resets in 2h 13m");
    await expect(dialog).toContainText("updated 2 min ago");
    if (phone()) await dialog.getByRole("button", { name: "Close" }).click();
    else await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await oxd.notify("session/update", { session_id: "a", type: "context" });
    await expect(meter(page)).toHaveAccessibleDescription("Usage only");
    await expect(meter(page)).toHaveText("");
    await meter(page).click();
    await expect(dialog.getByText("Weekly")).toBeVisible();
    await oxd.notify("session/update", { session_id: "a", type: "usage", usage: [] });
    await expect(dialog).toHaveCount(0);
    await expect(meter(page)).toHaveCount(0);
  });
  test("warns without opening", async ({ page, oxd }, info) => {
    await oxd.notify("session/update", { session_id: "a", type: "context", context: { tokens: 920, window: 1000 } });
    await oxd.notify("session/update", {
      session_id: "a",
      type: "usage",
      time: iso(0),
      usage: [{ interval_seconds: 18000, used_percent: 94, resets_at: iso(30) }],
    });
    await expect(meter(page).getByText("92%")).toBeVisible();
    await expect(meter(page).getByText("5h 94%")).toBeVisible();
    await expect(meter(page)).toHaveAccessibleDescription(/nearly full/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("meter-warning.png") });
  });
  test("a narrow chat drops the effort, then the percent, and restores them when it widens", async ({
    page,
    oxd,
  }, info) => {
    await oxd.notify("session/configured", { session_id: "a", ...model, model: "Opus 5.5 · Extended context" });
    await oxd.notify("session/update", { session_id: "a", type: "context", context: { tokens: 420, window: 1000 } });
    const percent = meter(page).getByText("42%");
    await expect(settings(page)).toHaveAccessibleName("Model: Opus 5.5 · Extended context, high");
    const effort = settings(page).getByText("high", { exact: true });
    if (phone()) await page.setViewportSize({ width: 500, height: 778 });
    await expect(effort).toBeVisible();
    await expect(percent).toBeVisible();
    if (phone()) {
      await page.setViewportSize({ width: 320, height: 778 });
    } else {
      await page.setViewportSize({ width: 701, height: 800 });
      const sidebar = page.getByRole("separator", { name: "Resize Sidebar" });
      await sidebar.focus();
      while (Number(await sidebar.getAttribute("aria-valuenow")) < 300) await page.keyboard.press("ArrowRight");
      await expect(effort).toBeHidden();
      await expect(percent).toBeVisible();
      while (Number(await sidebar.getAttribute("aria-valuenow")) < 400) await page.keyboard.press("ArrowRight");
    }
    await expect(effort).toBeHidden();
    await expect(percent).toBeHidden();
    await expect(meter(page)).toBeInViewport();
    await page.screenshot({ path: info.outputPath("strip-narrow.png") });
    await page.setViewportSize({ width: phone() ? 500 : 1440, height: 800 });
    await expect(effort).toBeVisible();
    await expect(percent).toBeVisible();
  });
});
