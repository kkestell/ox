import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { Update } from "../src/protocol.ts";
import { expect, type Ox, test } from "./oxd.ts";

const phone = () => test.info().project.name !== "desktop";
const settings = (page: Page) => page.getByRole("button", { name: /^Model:/ });
const permissionMode = (page: Page) => page.getByRole("button", { name: /^Permission Mode:/ });
const picker = (page: Page) => page.getByRole("dialog", { name: "Model" });
const efforts = (page: Page) => picker(page).getByRole("slider", { name: "Effort" });
const editor = (page: Page) => page.getByRole("textbox", { name: "Message" });
const sent = (page: Page, method: string) =>
  page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/rpc" && r.postDataJSON().method === method,
  );
const usageBar = (page: Page, window: string) =>
  page.getByRole("group", { name: "Usage" }).getByRole("meter", { name: `${window} usage` });
const chooseModel = async (page: Page, name: string) => {
  await settings(page).click();
  await picker(page)
    .getByRole("option", { name: new RegExp(`^${name},`) })
    .click();
  await page.keyboard.press("Escape");
};
async function readings(oxd: Ox, ...updates: Extract<Update, { type: "usage" | "context" }>[]) {
  const path = join(oxd.dir, "readings.jsonl");
  await writeFile(path, updates.map((update) => JSON.stringify(update)).join("\n"));
  await oxd.rpc("session/send", { session_id: "a", text: `play 0 ${path}` });
  await expect.poll(async () => (await oxd.rpc("session/get", { session_id: "a" })).state).toBe("idle");
}

const model = { model: "claude-opus-5-5", effort: "high", permission_mode: "auto" };

test.describe("session settings", () => {
  test.use({
    colorScheme: "dark",
    scene: {
      histories: {
        a: [
          { type: "prompt", text: "Check context" },
          { type: "done" },
          { type: "context", tokens: 420, window: 1000 },
        ],
      },
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [
            { id: "a", label: "Alpha", state: "parked", ago: 1, ...model },
            { id: "b", label: "Beta", state: "running", ago: 2, ...model },
          ],
        },
      ],
    },
  });

  test("a second click on a desktop settings trigger closes the picker", async ({ page }) => {
    test.skip(phone(), "Phone settings open in modal sheets.");
    await page.goto("/#a");
    for (const trigger of [permissionMode(page), settings(page)]) {
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await expect(trigger).toBeFocused();
    }
  });

  test("selects one catalog setting at a time on a parked session", async ({ page, oxd }, info) => {
    await page.goto("/#a");
    await expect(permissionMode(page)).toHaveAccessibleName("Permission Mode: Auto");
    await expect(settings(page)).toHaveText("Opus 5.5 High", { useInnerText: true });
    await expect(meter(page).getByText("42%")).toBeVisible();
    await page.screenshot({ path: info.outputPath("strip.png") });
    if (phone()) {
      await settings(page).tap();
    } else {
      await settings(page).focus();
      await page.keyboard.press("Enter");
    }
    const search = picker(page).getByRole("combobox", { name: "Search models" });
    if (phone()) {
      await expect(picker(page).getByRole("button", { name: "Close" })).toBeFocused();
      await expect(search).not.toBeFocused();
    } else {
      await expect(search).toBeFocused();
    }
    const options = picker(page).getByRole("option");
    await expect(options).toHaveText(["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
    await expect(picker(page).getByRole("option", { name: "Opus 5.5, Claude Code" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(efforts(page)).toHaveAccessibleName("Effort");
    await expect(efforts(page)).toHaveAttribute("aria-valuetext", "High");
    await page.screenshot({ path: info.outputPath("model-picker.png") });
    const request = sent(page, "session/configure");
    await picker(page).getByRole("option", { name: "Sonnet 5.5, Claude Code" }).click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "a", model: "claude-sonnet-5-5" });
    await expect(settings(page)).toHaveAccessibleName(/Sonnet 5.5/);
    await expect(picker(page)).toBeVisible();
    const effort = sent(page, "session/configure");
    // Medium is the second of five evenly spaced stops.
    const slider = (await efforts(page).boundingBox())!;
    await efforts(page).click({ position: { x: slider.width / 4, y: slider.height / 2 } });
    expect((await effort).postDataJSON().params).toEqual({ session_id: "a", effort: "medium" });
    await expect(efforts(page)).toHaveAttribute("aria-valuetext", "Medium");
    const key = sent(page, "session/configure");
    await efforts(page).press("ArrowRight");
    expect((await key).postDataJSON().params).toEqual({ session_id: "a", effort: "high" });
    await expect(efforts(page)).toHaveAttribute("aria-valuetext", "High");
    await oxd.rpc("session/configure", { session_id: "a", effort: "low" });
    await expect(efforts(page)).toHaveAttribute("aria-valuetext", "Low");
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await expect(settings(page)).toHaveText("Sonnet 5.5 Low", { useInnerText: true });
    if (!phone()) await expect(settings(page)).toBeFocused();
    await expect(permissionMode(page)).toHaveAccessibleName("Permission Mode: Auto");
    await permissionMode(page).click();
    await expect(page.getByRole("menuitemradio", { name: "Auto" })).toBeChecked();
    const modes = page.getByRole("menu", { name: "Permission mode" });
    if (phone())
      await expect(
        page.getByRole("dialog", { name: "Permission mode" }).getByRole("button", { name: "Close" }),
      ).toBeVisible();
    await page.screenshot({ path: info.outputPath("mode-list.png") });
    await page.keyboard.press("m");
    const manual = modes.getByRole("menuitemradio", { name: "Manual" });
    await expect(manual).toBeFocused();
    const mode = sent(page, "session/configure");
    await manual.press("Enter");
    expect((await mode).postDataJSON().params).toEqual({ session_id: "a", permission_mode: "manual" });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(permissionMode(page)).toHaveAccessibleName("Permission Mode: Manual");
    await permissionMode(page).click();
    await expect(page.getByRole("menuitemradio", { name: "Manual" })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    if (!phone()) {
      await settings(page).click();
      await readings(oxd, {
        type: "usage",
        usage: [
          { interval_seconds: 18000, used_percent: 94, resets_at: new Date(Date.now() + 1_800_000).toISOString() },
        ],
      });
      await expect(usageBar(page, "5-hour")).toHaveAttribute("aria-valuenow", "94");
      await expect(search).toBeFocused();
    }
  });

  test("shows the server-held choice without locking a working prompt", async ({ page, oxd }, info) => {
    await page.goto("/#b");
    await editor(page).fill("keep this");
    await chooseModel(page, "Sonnet 5.5");
    await expect(settings(page)).toHaveAccessibleName(/Sonnet 5.5/);
    await expect(page.getByRole("img", { name: "Settings pending" })).toBeVisible();
    await expect(settings(page)).toBeEnabled();
    await expect(editor(page)).toHaveValue("keep this");
    await page.screenshot({ path: info.outputPath("pending.png") });
    await chooseModel(page, "Opus 5.5");
    await expect(page.getByRole("img", { name: "Settings pending" })).toHaveCount(0);
    await chooseModel(page, "Sonnet 5.5");
    await expect(page.getByRole("img", { name: "Settings pending" })).toBeVisible();
    await expect(settings(page)).toBeEnabled();
    const request = sent(page, "session/send");
    await page.getByRole("button", { name: "Steer", exact: true }).click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "b", text: "keep this" });
    await oxd.rpc("session/interrupt", { session_id: "b" });
    await expect(page.getByRole("img", { name: "Settings pending" })).toHaveCount(0);
    await expect(settings(page)).toHaveAccessibleName(/Sonnet 5.5/);
    expect((await oxd.rpc("session/get", { session_id: "b" })).model).toBe("claude-sonnet-5-5");
    await editor(page).fill("another message");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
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
    await expect(settings(page)).toHaveAccessibleName(/Opus 5.5/);
    gate.resolve();
    await expect(page.getByRole("alertdialog", { name: "Can’t Configure Session" })).toContainText(
      "configuration refused",
    );
    await page.getByRole("button", { name: "OK" }).click();
    await expect(send).toBeEnabled();
    await expect(editor(page)).toHaveValue("unsent message");
    await expect(settings(page)).toHaveAccessibleName(/Opus 5.5/);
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
              { id: "refused", name: "Refused", efforts: null },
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
    await expect(settings(page)).toHaveAccessibleName(/unavailable/);
    await settings(page).click();
    await expect(picker(page).getByRole("option", { name: /^unavailable/ })).toHaveCount(0);
    await expect(picker(page).getByRole("option", { selected: true })).toHaveCount(0);
    await picker(page)
      .getByRole("option", { name: `${longName}, Pi` })
      .click();
    await page.keyboard.press("Escape");
    await expect(settings(page)).toHaveAccessibleName(new RegExp(longName));
    await editor(page).fill("message");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport();
    await expect(permissionMode(page)).toBeInViewport();
    await page.screenshot({ path: info.outputPath("long-model.png") });
    await settings(page).click();
    await expect(efforts(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await chooseModel(page, "None");
    await expect(settings(page)).toHaveAccessibleName(/None/);
    await settings(page).click();
    await expect(efforts(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await chooseModel(page, "Many");
    await expect(settings(page)).toHaveAccessibleName(/Many/);
    await settings(page).click();
    await expect(efforts(page)).toHaveAttribute("aria-valuetext", "Low");
    await oxd.rpc("session/configure", { session_id: "a", model: "none" });
    await expect(settings(page)).toHaveAccessibleName(/None/);
    await expect(efforts(page)).toHaveCount(0);
    await expect(picker(page)).toBeVisible();
  });

  test("reports a harness refusal when a held choice is applied after the turn", async ({ page, oxd }) => {
    await oxd.rpc("session/configure", { session_id: "a", model: "long" });
    await oxd.rpc("session/send", { session_id: "a", text: "wait 60000" });
    await page.goto("/#a");
    await editor(page).fill("unsent message");
    await chooseModel(page, "Refused");
    await expect(page.getByRole("img", { name: "Settings pending" })).toBeVisible();
    await oxd.rpc("session/interrupt", { session_id: "a" });
    await expect(page.getByRole("alertdialog", { name: "Can’t Configure Session" })).toContainText(
      "the fake harness refused model refused",
    );
    await page.getByRole("button", { name: "OK" }).click();
    await expect(settings(page)).toHaveAccessibleName(new RegExp(longName));
    await expect(editor(page)).toHaveValue("unsent message");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  });
});

test.describe("command completion", () => {
  const skills = Array.from({ length: 8 }, (_, i) => ({
    name: i === 0 ? "code-cleanup" : `skill-${i}`,
    description: i === 0 ? "Clean up the selected files" : `Skill ${i}`,
    argument_hint: "<file>",
  }));
  test.use({
    scene: {
      workspaces: [
        {
          name: "atlas",
          ago: 60,
          sessions: [
            { id: "a", label: "Alpha", harness: "pi", state: "parked", ago: 1 },
            { id: "b", label: "Beta", harness: "retired", state: "parked", ago: 2 },
          ],
        },
      ],
      skills,
    },
    colorScheme: "dark",
  });
  test("filters, navigates and completes without sending", async ({ page }, info) => {
    await page.goto("/#a");
    const input = editor(page);
    const options = page.getByRole("option");
    const list = page.getByRole("listbox", { name: "Commands" });
    await input.fill("/");
    await expect(options).toHaveCount(10);
    await input.pressSequentially("ea");
    await expect(input).toHaveValue("/ea");
    await expect(options).toHaveCount(2);
    const clear = list.getByRole("option", { name: /^\/clear/ });
    if (phone()) await clear.tap();
    else await clear.click();
    await expect(input).toHaveValue("/clear ");
    await expect(list).toHaveCount(0);
    await input.fill("/");
    await expect(options).toHaveCount(10);
    await input.press("Escape");
    await expect(list).toHaveCount(0);
    await input.fill("/EA");
    await expect(options).toHaveCount(2);
    for (const group of ["Commands", "Skills"]) {
      await expect(list.getByRole("heading", { name: group })).toBeVisible();
      await expect(list.getByRole("group", { name: group }).getByText("ea", { exact: true })).toBeVisible();
    }
    await expect(page.getByText("↑↓ choose · ↵ or tab insert · esc close")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("commands.png") });
    await input.fill("/");
    await expect(options).toHaveCount(10);
    const last = page.getByRole("option", { name: /^\/skill-7/ });
    await expect(last).toContainText("<file>");
    await input.press("ArrowUp");
    await expect(last).toHaveAttribute("aria-selected", "true");
    await expect(last).toBeInViewport();
    await input.press("Tab");
    await expect(input).toHaveValue("/skill-7 ");
    await expect(input).toBeFocused();
    await input.fill("/CO");
    await expect(list.getByRole("option", { name: /^\/compact/ })).toHaveAttribute("aria-selected", "true");
    await expect(list.getByRole("option", { name: /^\/code-cleanup/ })).toBeVisible();
    await page.keyboard.down("Enter");
    await expect(input).toHaveValue("/compact ");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await expect(input).toHaveValue("/compact ");
    await page.keyboard.up("Enter");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("/compact \n");
    // Undo a pick against a saved query, not an engine-specific group of earlier typing.
    await input.fill("/code");
    await page.reload();
    await expect(input).toHaveValue("/code");
    const pick = page.getByRole("option", { name: /^\/code-cleanup/ });
    const pickSkill = () => (phone() ? pick.tap() : pick.click());
    await pickSkill();
    await expect(input).toHaveValue("/code-cleanup ");
    await expect(input).toBeFocused();
    await input.press("Meta+z");
    await expect(input).toHaveValue("/code");
    await pickSkill();
    await input.pressSequentially("notes.md");
    const chip = page.getByText("/code-cleanup", { exact: true });
    await expect(chip).toBeVisible();
    await page.screenshot({ path: info.outputPath("command-token.png") });
    await page.reload();
    await expect(chip).toBeVisible();
    await expect(list).toHaveCount(0);
    const request = sent(page, "session/send");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect((await request).postDataJSON().params).toEqual({ session_id: "a", text: "/code-cleanup notes.md" });
  });
  test("a retired harness keeps its transcript and built-ins but refuses a send", async ({ page }) => {
    const calls: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === "/rpc") calls.push(r.postDataJSON().method);
    });
    await page.goto("/#b");
    const prior = page.getByRole("region", { name: "Transcript" }).getByText("Beta.", { exact: true });
    await expect(prior).toBeVisible();
    await editor(page).fill("/");
    await expect(page.getByRole("option")).toHaveCount(2);
    await expect(page.getByRole("option", { name: /^\/clear/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /^\/compact/ })).toBeVisible();
    expect(calls).not.toContain("skill/list");
    const input = editor(page);
    await input.fill("/unknown");
    await expect(page.getByRole("listbox", { name: "Commands" })).toHaveCount(0);
    await input.fill("/cle");
    await expect(page.getByRole("option", { name: /^\/clear/ })).toBeVisible();
    await page.keyboard.down("Enter");
    await expect(input).toHaveValue("/clear ");
    await page.keyboard.down("Enter");
    await expect(input).toHaveValue("/clear ");
    await page.keyboard.up("Enter");
    expect(calls).not.toContain("session/send");
    if (phone()) {
      await input.press("Enter");
      await expect(input).toHaveValue("/clear \n");
      expect(calls).not.toContain("session/send");
      await page.getByRole("button", { name: "Send", exact: true }).tap();
    } else {
      const request = sent(page, "session/send");
      await input.press("Enter");
      expect((await request).postDataJSON().params).toEqual({ session_id: "b", text: "/clear " });
    }
    await expect(page.getByRole("alert")).toHaveText('harness "retired" is no longer available');
    await expect(prior).toBeVisible();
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
      catalog: {
        defaults: { harness: "claude", ...model },
        harnesses: {
          claude: {
            models: [{ id: model.model, name: "Opus 5.5 · Extended context", efforts: [{ id: "high", name: "High" }] }],
          },
        },
      },
      workspaces: [
        { name: "atlas", ago: 60, sessions: [{ id: "a", label: "Alpha", state: "parked", ago: 1, ...model }] },
      ],
    },
  });
  async function open(page: Page) {
    await page.goto("/#a");
    await expect(editor(page)).toBeEditable();
  }
  test("shows and clears live readings and updates the open picker on a minute tick", async ({ page, oxd }, info) => {
    // The daemon timestamps its reading on the real clock; the page starts a minute and a half ahead.
    const now = Date.now() + 90_000;
    await page.clock.install({ time: now });
    await open(page);
    await expect(meter(page)).toHaveCount(0);
    const weekly = new Date(now);
    weekly.setUTCDate(weekly.getUTCDate() + 2);
    weekly.setUTCHours(9, 0, 0, 0);
    const day = weekly.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
    await readings(oxd, { type: "context", context: { tokens: 84200, window: 200000 } });
    await expect(meter(page)).toHaveText("42%");
    // Usage arrives after the context meter mounts. Both views must tick together.
    await page.clock.fastForward(15_000);
    await readings(oxd, {
      type: "usage",
      usage: [
        { interval_seconds: 18000, used_percent: 62, resets_at: new Date(now + 134.5 * 60_000).toISOString() },
        { interval_seconds: 604800, used_percent: 31, resets_at: weekly.toISOString() },
      ],
    });
    if (phone()) {
      await expect(page.getByRole("group", { name: "Usage" })).toHaveCount(0);
    } else {
      await expect(usageBar(page, "5-hour")).toHaveText("5h62%2h 14m");
      await expect(usageBar(page, "5-hour")).toHaveAttribute("aria-valuetext", "62%, ahead of pace, resets in 2h 14m");
      await expect(usageBar(page, "Weekly")).toHaveText(`7d31%${day} 09:00`);
      await expect(usageBar(page, "Weekly")).toBeInViewport();
    }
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
      `behind pace · resets ${day} 09:00`,
      "updated 1 min ago",
    ]) {
      await expect(dialog.getByText(text, { exact: true })).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath("meter-open.png") });
    await page.clock.fastForward(50_000);
    await expect(dialog).toContainText("resets in 2h 13m");
    await expect(dialog).toContainText("updated 2 min ago");
    if (phone()) await dialog.getByRole("button", { name: "Close" }).click();
    else await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    if (!phone()) await expect(usageBar(page, "5-hour")).toContainText("2h 13m");
    await readings(oxd, { type: "context" });
    await expect(meter(page)).toHaveAccessibleDescription("Usage only");
    await expect(meter(page)).toHaveText("");
    await meter(page).click();
    await expect(dialog.getByText("Weekly")).toBeVisible();
  });
  test("losing the only context reading closes its picker", async ({ page, oxd }) => {
    await open(page);
    await readings(oxd, { type: "context", context: { tokens: 420, window: 1000 } });
    await meter(page).click();
    const dialog = page.getByRole("dialog", { name: phone() ? "Session" : "Context and usage" });
    await expect(dialog).toBeVisible();
    await readings(oxd, { type: "context" });
    await expect(dialog).toHaveCount(0);
    await expect(meter(page)).toHaveCount(0);
  });
  test("warns without opening", async ({ page, oxd }, info) => {
    await open(page);
    await readings(
      oxd,
      { type: "context", context: { tokens: 920, window: 1000 } },
      {
        type: "usage",
        usage: [
          { interval_seconds: 18000, used_percent: 94, resets_at: new Date(Date.now() + 1_800_000).toISOString() },
        ],
      },
    );
    await expect(meter(page).getByText("92%")).toBeVisible();
    if (phone()) {
      await expect(meter(page).getByText("5h 94%")).toBeVisible();
      await expect(meter(page)).toHaveAccessibleDescription("92% context, nearly full · 5h 94%");
    } else {
      await expect(usageBar(page, "5-hour")).toHaveAttribute("aria-valuenow", "94");
      await expect(meter(page)).toHaveText("92%");
      await expect(meter(page)).toHaveAccessibleDescription("92% context, nearly full");
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("meter-warning.png") });
  });
  test("keeps settings and context reachable in a narrow chat", async ({ page, oxd }) => {
    await open(page);
    const resets_at = new Date(Date.now() + 3_600_000).toISOString();
    await readings(
      oxd,
      { type: "context", context: { tokens: 420, window: 1000 } },
      {
        type: "usage",
        usage: [
          { interval_seconds: 18000, used_percent: 20, resets_at },
          { interval_seconds: 604800, used_percent: 10, resets_at },
        ],
      },
    );
    if (!phone()) await expect(usageBar(page, "Weekly")).toBeInViewport();
    await expect(settings(page)).toHaveAccessibleName("Model: Opus 5.5 · Extended context, High");
    if (phone()) {
      await page.setViewportSize({ width: 320, height: 778 });
    } else {
      // Leave room for only part of the first window. It must hide as a whole.
      await page.setViewportSize({ width: 1000, height: 800 });
      await expect(usageBar(page, "5-hour")).not.toBeInViewport();
      await page.setViewportSize({ width: 701, height: 800 });
      const sidebar = page.getByRole("separator", { name: "Resize Sidebar" });
      await sidebar.focus();
      // The sidebar widens until the chat, beside the Files pane, is at its narrowest.
      for (let step = 0; step < 20; step++) await page.keyboard.press("ArrowRight");
    }
    await expect(permissionMode(page)).toBeInViewport();
    await expect(settings(page)).toBeInViewport();
    await expect(settings(page)).toHaveText("Opus 5.5 · Extended context High", { useInnerText: true });
    await expect(meter(page).getByText("42%")).toBeVisible();
    await expect(meter(page)).toBeInViewport();
    // The usage windows that no longer fit beside the controls clip away.
    if (!phone()) await expect(usageBar(page, "Weekly")).not.toBeInViewport();
    await settings(page).click();
    await expect(picker(page)).toBeVisible();
  });
});
