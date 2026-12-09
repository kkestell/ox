import { describe, expect, test } from "vitest";
import { validateAndSummarize } from "./report.ts";
import type { Sample } from "./sample.ts";
import { checkpoints, fragments, stream, turns } from "./scripts.ts";

function valid(): Sample {
  return {
    browser: "chromium",
    mode: "profiling",
    sends: stream.map((_, i) => 25 * i),
    acknowledgments: fragments,
    elapsed: 6100,
    counters: { TaskDuration: 480, ScriptDuration: 240, LayoutDuration: 120, RecalcStyleDuration: 60 },
    page: {
      start: 100,
      end: 6200,
      history: { prompt: turns, text_delta: turns, tool_use: turns, tool_result: turns, result: turns },
      errors: [],
      resultReceived: false,
      arrivals: stream.map((fragment, i) => ({ fragment: { ...fragment }, at: 101 + 25 * i })),
      checkpoints: checkpoints.map(({ fragment }) => ({ fragment, at: 110 + 25 * (fragment - 1) })),
      frames: [10, 20, 30, 40, 50],
      longTasks: [],
      commits: [
        { start: 120, end: 121 },
        { start: 150, end: 153 },
      ],
      mountCommits: 1,
    },
  };
}

describe("profile samples", () => {
  test("summarizes known timings per verified delivered fragment", () => {
    const summary = validateAndSummarize(valid());
    expect(summary.deliveredFragments).toBe(fragments);
    expect(summary.sourceCadence.rate).toBe(40);
    expect(summary.frames).toEqual({ count: 5, p50: 30, p95: 50, max: 50 });
    expect(summary.longTasks).toEqual({ count: 0, total: 0, perFragment: 0, max: 0 });
    expect(summary.commits).toEqual({ count: 2, total: 4, perFragment: 4 / fragments, p50: 1, p95: 3, max: 3 });
    expect(summary.counters).toMatchObject({
      ScriptDuration: { total: 240, perFragment: 1, busyPercent: 24000 / 6100 },
    });
  });
  test("records explicit WebKit unavailability", () => {
    const sample = valid();
    sample.browser = "webkit";
    sample.counters = { unavailable: "CDP absent" };
    sample.page.longTasks = { unavailable: "longtask absent" };
    sample.page.commits = { unavailable: "timeStamp absent" };
    expect(validateAndSummarize(sample)).toMatchObject({
      counters: sample.counters,
      longTasks: sample.page.longTasks,
      commits: sample.page.commits,
    });
  });
  const invalid: [string, (sample: Sample) => void][] = [
    [
      "elapsed duration",
      (s) => {
        s.elapsed = 0;
      },
    ],
    [
      "history prompt count",
      (s) => {
        s.page.history = {};
      },
    ],
    [
      "acknowledged fragment count",
      (s) => {
        s.acknowledgments--;
      },
    ],
    [
      "delivered fragment count",
      (s) => {
        s.page.arrivals.pop();
      },
    ],
    [
      "fragment 1 identity/order/content",
      (s) => {
        [s.page.arrivals[0], s.page.arrivals[1]] = [s.page.arrivals[1], s.page.arrivals[0]];
      },
    ],
    [
      "fragment 1 identity/order/content",
      (s) => {
        s.page.arrivals[0].fragment.text = "wrong";
      },
    ],
    [
      "fewer than four pre-final checkpoints",
      (s) => {
        for (const p of s.page.checkpoints) p.at = 6190;
      },
    ],
    [
      "source cadence",
      (s) => {
        s.sends = s.sends.map((n) => n * 2);
      },
    ],
    [
      "source cadence",
      (s) => {
        s.sends = s.sends.map((n) => n / 20);
      },
    ],
    [
      "missing or invalid frame intervals",
      (s) => {
        s.page.frames = [];
      },
    ],
    [
      "missing or invalid frame intervals",
      (s) => {
        s.page.frames = [Infinity];
      },
    ],
    [
      "missing or invalid frame intervals",
      (s) => {
        s.page.frames = [-1];
      },
    ],
    [
      "missing mount or stream commits",
      (s) => {
        s.page.commits = [];
      },
    ],
    [
      "missing mount or stream commits",
      (s) => {
        s.page.mountCommits = 0;
      },
    ],
    [
      "invalid interval",
      (s) => {
        s.page.commits = [{ start: 110, end: 109 }];
      },
    ],
    [
      "invalid interval",
      (s) => {
        s.page.longTasks = [{ start: 110, end: NaN }];
      },
    ],
    [
      "invalid CDP time deltas",
      (s) => {
        s.counters = { TaskDuration: 1, ScriptDuration: NaN, LayoutDuration: 1, RecalcStyleDuration: 1 };
      },
    ],
    [
      "invalid CDP time deltas",
      (s) => {
        s.counters = { TaskDuration: -1, ScriptDuration: 1, LayoutDuration: 1, RecalcStyleDuration: 1 };
      },
    ],
    [
      "invalid CDP time deltas",
      (s) => {
        s.counters = { TaskDuration: 1, ScriptDuration: 1, LayoutDuration: 0, RecalcStyleDuration: 1 };
      },
    ],
    [
      "required CDP counters unavailable",
      (s) => {
        s.counters = { unavailable: "missing" };
      },
    ],
    [
      "required long-task API unavailable",
      (s) => {
        s.page.longTasks = { unavailable: "missing" };
      },
    ],
    [
      "required commit API unavailable",
      (s) => {
        s.page.commits = { unavailable: "missing" };
      },
    ],
  ];
  test.each(invalid)("rejects %s", (message, alter) => {
    const sample = valid();
    alter(sample);
    expect(() => validateAndSummarize(sample)).toThrow(message);
  });
});
