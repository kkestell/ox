import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release } from "node:os";
import { test as base, expect, root } from "../tests/oxd.ts";
import { openPage, type ProfilePage } from "./browser.ts";
import {
  activate,
  armStream,
  arrange,
  controlFrames,
  install,
  replyContent,
  scrollTranscript,
  verifyActivation,
  verifyScroll,
} from "./interactions.ts";
import { produce } from "./producer.ts";
import { cases, checkControl, checkSource, frameP95, workMetric } from "./report.ts";
import {
  checkpoints,
  expectedReply,
  heading,
  historyMarker,
  messageId,
  prompt,
  scenarios,
  scrollSteps,
  sessionId,
  turns,
} from "./scripts.ts";

const test = base.extend<{ profilePage: ProfilePage }>({
  profilePage: async ({ oxd: _oxd }, use, info) => {
    const engine = info.project.name;
    if (engine !== "chromium" && engine !== "safari") throw Error(`unknown browser ${engine}`);
    let page: ProfilePage | undefined;
    try {
      page = await openPage(engine);
      await use(page);
    } finally {
      await page?.close();
      rmSync(info.outputPath("scene.json"), { force: true });
    }
  },
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const tail = historyMarker(turns);
const markers = checkpoints.map((c) => c.text);
for (const scenario of cases) {
  test.describe(scenario, () => {
    test.use({ scene: scenarios[scenario] });
    test("production interaction", async ({ oxd, profilePage: page }, info) => {
      const engine = info.project.name;
      if (engine !== "chromium" && engine !== "safari") throw Error(`unknown browser ${engine}`);
      const repetition = info.repeatEachIndex;
      const evidence: Record<string, unknown> = {};
      try {
        const hash =
          scenario === "session"
            ? "Short"
            : scenario === "files"
              ? "Short/files"
              : scenario === "sidebar"
                ? ""
                : sessionId;
        const environment = {
          date: new Date().toISOString(),
          revision: git("rev-parse", "HEAD"),
          dirty: git("status", "--porcelain"),
          cpu: cpus()[0].model,
          arch: arch(),
          platform: platform(),
          release: release(),
          version: page.version,
        };
        evidence.environment = environment;
        const control = async (when: "before" | "after") => {
          if (engine !== "safari") return;
          await page.goto("about:blank");
          await page.evaluate(install, null);
          const sample = await page.evaluate(controlFrames, null);
          evidence[`${when}Control`] = sample;
          checkControl(sample.frames, sample.errors);
        };
        await control("before");
        await page.goto(`${oxd.url}/#${hash}`);
        await page.evaluate(install, null);
        evidence.environment = { ...environment, viewport: await page.evaluate(arrange, { scenario, tail }) };
        const startWork = async () => {
          if (page.engine === "chromium") await page.work.start();
        };
        const finishWork = async (safariMetric: () => number) => {
          if (page.engine === "safari") return safariMetric();
          const counters = await page.work.stop();
          evidence.counters = counters;
          return workMetric(scenario, counters.TaskDuration);
        };
        let ms: number;
        if (scenario === "scroll") {
          await startWork();
          const scroll = await page.evaluate(scrollTranscript, scrollSteps);
          ms = await finishWork(() => frameP95(scroll.frames));
          evidence.scroll = { ...scroll, ...(await page.evaluate(verifyScroll, scroll)) };
        } else if (scenario === "stream") {
          await oxd.notify("session/update", {
            session_id: sessionId,
            message_id: messageId,
            type: "prompt",
            text: prompt,
          });
          await page.evaluate(armStream, { prompt, markers });
          await startWork();
          const source = { sends: [] as number[], acknowledgments: 0 };
          evidence.source = source;
          await produce(oxd, source);
          evidence.cadence = checkSource(source.sends, source.acknowledgments);
          const sample = await page.evaluate(() => window.streamDone, null);
          ms = await finishWork(() => frameP95(sample.frames));
          evidence.stream = sample;
          expect(sample.shown.at(-1)?.text).toBe(markers.at(-1));
          const lastFrame = sample.shown.at(-1)!.frame;
          expect(
            new Set(sample.shown.filter((p) => p.frame < lastFrame).map((p) => p.frame)).size,
          ).toBeGreaterThanOrEqual(4);
          const content = await page.evaluate(replyContent, { heading, marker: markers.at(-1)! });
          expect(content).toEqual(expectedReply);
        } else {
          await startWork();
          const sample = await page.evaluate(activate, { scenario, tail });
          ms = await finishWork(() => sample.elapsed);
          evidence.activation = { ...sample, first: await page.evaluate(verifyActivation, { scenario, tail }) };
        }
        const errors = await page.evaluate(() => window.profile.errors, null);
        evidence.errors = errors;
        expect(errors).toEqual([]);
        await control("after");
        const measurement = { engine, scenario, repetition, ms };
        writeFileSync(info.outputPath("result.json"), JSON.stringify({ ...measurement, ...evidence, errors }, null, 2));
        await info.attach("measurement", { body: JSON.stringify(measurement), contentType: "application/json" });
      } catch (error) {
        writeFileSync(
          info.outputPath("diagnostic.json"),
          JSON.stringify({ engine, scenario, repetition, ...evidence, error: String(error) }, null, 2),
        );
        throw error;
      }
    });
  });
}
