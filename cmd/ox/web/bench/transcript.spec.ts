import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { arch, cpus, platform, release } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "@playwright/test";
import { expect, root, test } from "../tests/oxd.ts";
import * as instruments from "./page.ts";
import { validateAndSummarize } from "./report.ts";
import type { Mode, Sample } from "./sample.ts";
import {
  checkpoints,
  expectedReply,
  fragments,
  heading,
  historyMarker,
  historyRows,
  historyUpdates,
  messageId,
  prompt,
  rate,
  scene,
  sessionId,
  stream,
  turns,
} from "./scripts.ts";

const require = createRequire(import.meta.url);
const finalMarker = checkpoints.at(-1)!.text;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 10_000 }).trim();

test.use({ scene });

async function routeProfilingBuild(page: Page, url: string) {
  const dist = process.env.OX_PROFILE_DIST;
  if (!dist) throw Error("profiling build missing");
  await page.route(`${url}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/" || path.startsWith("/assets/")) {
      await route.fulfill({ path: join(dist, path === "/" ? "index.html" : path) });
    } else await route.continue();
  });
}

async function verifyReply(transcript: Locator, page: Page) {
  await expect(transcript.getByText(finalMarker, { exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Scroll to Bottom" })).toHaveCount(0);
  await expect(transcript.getByRole("heading", { name: heading, exact: true })).toBeAttached();
  await expect(transcript.getByRole("list").filter({ hasText: "Check the state of passage 29." })).toBeAttached();
  // Inspect semantic Markdown elements in reading order after the uniquely named live heading.
  const rendered = await transcript.evaluate((region, title) => {
    const elements = Array.from(region.querySelectorAll("h2,p,li,code"));
    const first = elements.findIndex((el) => el.tagName === "H2" && el.textContent === title);
    return elements.slice(first).map((el) => ({ tag: el.tagName.toLowerCase(), text: el.textContent }));
  }, heading);
  expect(rendered).toEqual(expectedReply);
}

test("long fast-streaming transcript", async ({ page, oxd, browser, browserName }, info) => {
  const mode: Mode = info.project.name.endsWith("-profiling") ? "profiling" : "production";
  const metadata = {
    time: new Date().toISOString(),
    revision: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain"),
    environment: {
      platform: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0].model,
      browser: browserName,
      browserVersion: browser.version(),
      react: require("react/package.json").version,
      viewport: page.viewportSize(),
      mode,
    },
    fixture: { turns, historyRows, historyUpdates, fragments, rate },
  };
  const sends: number[] = [];
  let acknowledgments = 0;
  let sample: Sample | undefined;
  let began = false;
  let metrics: Awaited<ReturnType<typeof instruments.counters>> | undefined;
  try {
    if (mode === "profiling") await routeProfilingBuild(page, oxd.url);
    await instruments.install(page, mode);
    await page.goto(`/#${sessionId}`);
    const transcript = page.getByRole("region", { name: "Transcript" });
    expect(stream).toHaveLength(fragments);
    expect((scene.histories as Record<string, unknown[]>)[sessionId]).toHaveLength(turns * 4);
    await expect(transcript.getByText(historyMarker(turns), { exact: true })).toBeInViewport();
    await expect(transcript.getByText(historyMarker(1), { exact: true })).toHaveCount(0);
    const initial = await instruments.observations(page);
    expect(initial.history).toEqual({
      prompt: turns,
      text_delta: turns,
      tool_use: turns,
      tool_result: turns,
      result: turns,
    });
    await oxd.notify("session/update", { session_id: sessionId, message_id: messageId, type: "prompt", text: prompt });
    await expect(transcript.getByText(prompt, { exact: true })).toBeInViewport();
    await instruments.settle(page);
    metrics = await instruments.counters(page);
    await metrics.start();
    await instruments.start(page);
    began = true;
    const start = performance.now();
    for (const [i, fragment] of stream.entries()) {
      const wait = start + (i * 1000) / rate - performance.now();
      if (wait > 0) await delay(wait);
      sends.push(performance.now());
      await oxd.notify("session/update", fragment);
      acknowledgments++;
    }
    await expect(transcript.getByText(finalMarker, { exact: true })).toBeAttached({ timeout: 20_000 });
    await instruments.stop(page);
    const counters = await metrics.stop();
    const observed = await instruments.observations(page);
    const elapsed = observed.end - observed.start;
    sample = {
      browser: browserName as Sample["browser"],
      mode,
      sends,
      acknowledgments,
      elapsed,
      page: observed,
      counters,
    };
    const summary = validateAndSummarize(sample);
    await verifyReply(transcript, page);
    await page.screenshot({ path: info.outputPath("transcript.png") });
    await oxd.notify("session/update", {
      session_id: sessionId,
      message_id: messageId,
      type: "result",
      result: { text: "", is_error: false },
    });
    await expect.poll(async () => (await instruments.observations(page)).resultReceived).toBe(true);
    await instruments.settle(page);
    await verifyReply(transcript, page);
    expect((await instruments.observations(page)).errors).toEqual([]);
    const path = info.outputPath("result.json");
    writeFileSync(path, JSON.stringify({ ...metadata, sample, summary }, null, 2));
    console.log(`${info.project.name}: ${JSON.stringify(summary)}\n${path}`);
  } catch (error) {
    if (began) await page.evaluate(() => window.transcriptProfile.stop()).catch(() => undefined);
    const observed = await instruments.observations(page).catch(() => undefined);
    writeFileSync(
      info.outputPath("diagnostic.json"),
      JSON.stringify({ ...metadata, sends, acknowledgments, sample, observed, error: String(error) }, null, 2),
    );
    throw error;
  } finally {
    try {
      await metrics?.close();
    } finally {
      rmSync(info.outputPath("scene.json"), { force: true });
    }
  }
});
