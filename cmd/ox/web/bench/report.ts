import type { Interval, Sample } from "./sample.ts";
import { checkpoints, fragments, rate, stream, turns } from "./scripts.ts";

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(`invalid profile: ${message}`);
}
const finite = (value: number) => Number.isFinite(value);
const positive = (value: number) => finite(value) && value > 0;
const nonnegative = (value: number) => finite(value) && value >= 0;

function statistics(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1];
  return { count: sorted.length, p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1)! };
}

function cadence(times: readonly number[]) {
  const intervals = times.slice(1).map((time, i) => time - times[i]);
  requireValid(intervals.every(nonnegative) && times.every(finite), "invalid cadence timestamps");
  const elapsed = times.at(-1)! - times[0];
  requireValid(positive(elapsed), "zero cadence duration");
  return { rate: ((times.length - 1) * 1000) / elapsed, intervals: statistics(intervals) };
}

export function validateAndSummarize(sample: Sample) {
  const { page, sends, elapsed, browser, mode, counters } = sample;
  requireValid(positive(elapsed) && nonnegative(page.start) && positive(page.end - page.start), "elapsed duration");
  requireValid(page.errors.length === 0, page.errors.join("; "));
  for (const type of ["prompt", "text_delta", "tool_use", "tool_result", "result"]) {
    requireValid(page.history?.[type] === turns, `history ${type} count`);
  }
  requireValid(Object.keys(page.history!).length === 5, "unexpected history updates");
  requireValid(sends.length === fragments && sample.acknowledgments === fragments, "acknowledged fragment count");
  requireValid(page.arrivals.length === fragments, "delivered fragment count");
  for (const [i, { fragment, at }] of page.arrivals.entries()) {
    const expected = stream[i];
    requireValid(
      fragment.session_id === expected.session_id &&
        fragment.message_id === expected.message_id &&
        fragment.type === expected.type &&
        fragment.text === expected.text,
      `fragment ${i + 1} identity/order/content`,
    );
    requireValid(at >= page.start && at <= page.end, `arrival ${i + 1} outside stream window`);
  }
  const sourceCadence = cadence(sends);
  requireValid(Math.abs(sourceCadence.rate - rate) <= rate * 0.1, "source cadence outside 10% of target");
  const arrivalCadence = cadence(page.arrivals.map(({ at }) => at));
  const finalArrival = page.arrivals.at(-1)!.at;
  let previous = 0;
  let progressive = 0;
  for (const point of page.checkpoints) {
    requireValid(
      checkpoints.some(({ fragment }) => fragment === point.fragment) && point.fragment > previous,
      "checkpoint order/identity",
    );
    requireValid(
      point.at >= page.arrivals[point.fragment - 1].at && point.at <= page.end,
      "checkpoint outside arrival/window bounds",
    );
    if (point.fragment < fragments && point.at < finalArrival) progressive++;
    previous = point.fragment;
  }
  requireValid(previous === fragments, "missing final checkpoint");
  requireValid(progressive >= 4, "fewer than four pre-final checkpoints rendered");
  requireValid(page.frames.length > 0 && page.frames.every(positive), "missing or invalid frame intervals");
  const summarizeIntervals = (intervals: Interval[]) => {
    requireValid(
      intervals.every(({ start, end }) => start >= page.start && end <= page.end && positive(end - start)),
      "invalid interval or outside stream window",
    );
    const durations = intervals.map(({ start, end }) => end - start);
    const total = durations.reduce((sum, duration) => sum + duration, 0);
    return {
      count: durations.length,
      total,
      perFragment: total / fragments,
      ...(durations.length ? statistics(durations) : { max: 0 }),
    };
  };
  const longTasks = Array.isArray(page.longTasks) ? summarizeIntervals(page.longTasks) : page.longTasks;
  if ("unavailable" in longTasks)
    requireValid(browser === "webkit" && longTasks.unavailable.length > 0, "required long-task API unavailable");
  const commits = Array.isArray(page.commits) ? summarizeIntervals(page.commits) : page.commits;
  if (mode === "profiling") {
    if ("unavailable" in commits)
      requireValid(browser === "webkit" && commits.unavailable.length > 0, "required commit API unavailable");
    else
      requireValid(
        commits.count > 0 && Number.isInteger(page.mountCommits) && page.mountCommits > 0,
        "missing mount or stream commits",
      );
  } else
    requireValid(
      "unavailable" in commits && commits.unavailable.length > 0,
      "production renderer must not report commit metrics",
    );
  let browserCounters:
    | { unavailable: string }
    | Record<string, { total: number; perFragment: number; busyPercent: number }>;
  if ("unavailable" in counters) {
    requireValid(browser === "webkit" && counters.unavailable.length > 0, "required CDP counters unavailable");
    browserCounters = counters;
  } else {
    requireValid(
      nonnegative(counters.TaskDuration) &&
        positive(counters.ScriptDuration) &&
        positive(counters.LayoutDuration) &&
        positive(counters.RecalcStyleDuration),
      "invalid CDP time deltas",
    );
    browserCounters = Object.fromEntries(
      Object.entries(counters).map(([name, total]) => [
        name,
        {
          total,
          perFragment: total / fragments,
          busyPercent: (100 * total) / elapsed,
        },
      ]),
    );
  }
  return {
    elapsed,
    deliveredFragments: fragments,
    sourceCadence,
    arrivalCadence,
    progressiveCheckpoints: progressive,
    frames: statistics(page.frames),
    longTasks,
    commits,
    counters: browserCounters,
  };
}
