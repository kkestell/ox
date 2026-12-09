import { expect, it } from "vitest";
import { contextFraction, contextSummary, reading, windowName } from "./usage.ts";

const reset = Date.parse("2026-12-09T12:00:00Z");
const window = { interval_seconds: 5 * 3600, used_percent: 50, resets_at: new Date(reset).toISOString() };
it("rounds usage, names windows, and shows compact countdown or reset", () => {
  expect(windowName(window)).toBe("5h");
  expect(windowName({ ...window, interval_seconds: 7 * 86400 })).toBe("7d");
  expect(reading({ ...window, used_percent: 49.9 }, reset - 9000000)).toEqual({
    kind: "current",
    percent: 50,
    pace: undefined,
    left: "2h 30m",
  });
  expect(reading(window, reset - 1)).toMatchObject({ left: "1m" });
  expect(reading(window, reset)).toEqual({ kind: "reset" });
});
it("uses inclusive pace boundaries and clamps elapsed time before the start", () => {
  for (const [percent, pace] of [
    [25, "very-under"],
    [40, "under"],
    [41, undefined],
    [59, undefined],
    [60, "over"],
    [75, "very-over"],
  ] as const) {
    expect(reading({ ...window, used_percent: percent }, reset - 9000000)).toMatchObject({ pace });
  }
  expect(reading({ ...window, used_percent: 0 }, reset - 36000000)).toMatchObject({ pace: undefined });
});
it("clamps the context ring and formats its accessible summary", () => {
  expect(contextFraction({ tokens: 0, window: 100 })).toBe(0);
  expect(contextFraction({ tokens: 500, window: 1000 })).toBe(0.5);
  expect(contextFraction({ tokens: 1100, window: 1000 })).toBe(1);
  expect(contextSummary({ tokens: 12500, window: 50000 })).toBe("25% of 50,000 tokens used");
});
