import assert from "node:assert/strict";
import { test } from "node:test";
import { contextFraction, contextSummary, reading, windowName } from "./src/usageWindow.ts";

const now = Date.parse("2026-01-01T12:00:00Z");
const window = { interval_seconds: 3600, resets_at: "2026-01-01T12:30:00Z" };

test("usage pace compares usage points to elapsed points", () => {
  for (const [percent, pace] of [
    [25, "very-under"],
    [40, "under"],
    [50, undefined],
    [60, "over"],
    [75, "very-over"],
  ]) {
    assert.deepEqual(reading({ ...window, used_percent: percent }, now), {
      kind: "current",
      percent,
      pace,
      left: "30m",
    });
  }
});

test("a window displays its duration and time left, or reset", () => {
  const usage = { interval_seconds: 7 * 86400, used_percent: 28.2, resets_at: "2026-01-07T21:00:00Z" };
  assert.equal(windowName(usage), "7d");
  assert.equal(reading(usage, now).left, "6d 9h");
  assert.deepEqual(reading(usage, Date.parse(usage.resets_at)), { kind: "reset" });
});

test("context ring clamps its fraction and summarizes in tokens", () => {
  assert.equal(contextFraction({ tokens: 50000, window: 200000 }), 0.25);
  assert.equal(contextFraction({ tokens: 210000, window: 200000 }), 1);
  assert.equal(contextSummary({ tokens: 50000, window: 200000 }), "25% of 200,000 tokens used");
});
