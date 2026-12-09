import { describe, expect, test } from "vitest";
import {
  cases,
  checkControl,
  engines,
  frameP95,
  type Limits,
  type Measurement,
  matrix,
  validateAndSummarize,
  workMetric,
} from "./report.ts";
import type { Sample } from "./sample.ts";
import { checkpoints, fragments, scrollSteps, stream, turns } from "./scripts.ts";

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

describe("production budgets", () => {
  const budgets: Limits = Object.fromEntries(
    engines.map((engine) => [engine, Object.fromEntries(cases.map((name) => [name, 20]))]),
  ) as Limits;
  const samples = (): Measurement[] =>
    engines.flatMap((engine) =>
      cases.flatMap((scenario) => [26, 16, 20].map((ms, repetition) => ({ engine, scenario, repetition, ms }))),
    );
  test("uses nearest-rank frame p95 and the median of three; equality passes", () => {
    expect(frameP95([...Array.from({ length: 19 }, (_, i) => i + 1), 40])).toBe(19);
    const rows = matrix(samples(), budgets);
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row).toMatchObject({ median: 20, range: [16, 26], verdict: "PASS" });
  });
  test("budgets all main-thread CPU work, normalized by the fixed workload for stream and scroll", () => {
    for (const scenario of ["session", "sidebar", "files"] as const) expect(workMetric(scenario, 25)).toBe(25);
    expect(workMetric("stream", fragments * 5)).toBe(5);
    expect(workMetric("scroll", scrollSteps * 8)).toBe(8);
    for (const invalid of [0, -1, NaN, Infinity])
      expect(() => workMetric("stream", invalid)).toThrow("missing or invalid main-thread CPU time");
    expect(
      matrix(
        samples().map((s) => ({ ...s, ms: 0 })),
        budgets,
      ).every((r) => r.verdict === "INVALID"),
    ).toBe(true);
  });
  test("retains every miss without rounding near the limit", () => {
    const batch = samples();
    for (const sample of batch) if (sample.scenario === "session" && sample.ms === 20) sample.ms += 0.00001;
    const misses = matrix(batch, budgets).filter((r) => r.verdict === "MISS");
    expect(misses.map((r) => [r.engine, r.scenario])).toEqual([
      ["chromium", "session"],
      ["safari", "session"],
    ]);
  });
  test("rejects absent engines, cases, repetitions, duplicate repetitions and nonfinite measurements", () => {
    const batch = samples();
    const invalid = (rows: Measurement[]) => matrix(rows, budgets).filter((r) => r.verdict === "INVALID").length;
    expect(invalid(batch.filter((s) => s.engine !== "safari"))).toBe(5);
    expect(invalid(batch.filter((s) => s.scenario !== "stream"))).toBe(2);
    expect(invalid(batch.slice(1))).toBe(1);
    expect(invalid([...batch, batch[0]])).toBe(1);
    batch[0].ms = NaN;
    expect(invalid(batch)).toBe(1);
    expect(() => frameP95([16, Infinity])).toThrow("invalid frame intervals");
  });
  test("an empty-page cadence miss invalidates the measurement environment", () => {
    expect(() => checkControl([16.7, 20], [])).not.toThrow();
    expect(() => checkControl([16.7, 66.7], [])).toThrow("measurement environment is too slow");
    expect(() => checkControl([16.7], ["visibility changed to hidden"])).toThrow("visibility changed to hidden");
  });
  test("a missing limit is not a measurement or a pass", () => {
    expect(matrix(samples(), { ...budgets, safari: {} }).filter((r) => r.verdict === "NO LIMIT")).toHaveLength(5);
  });
});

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
