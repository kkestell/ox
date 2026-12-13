import { expect, it } from "vitest";
import { meter, reading, usageAge } from "./usage.ts";

const reset = new Date(2026, 11, 10, 9).getTime();
const window = { interval_seconds: 18000, used_percent: 50, resets_at: new Date(reset).toISOString() };

it("warns at 85 percent context", () => {
  const context = (tokens: number) => meter({ context: { tokens, window: 1000 }, usage: [] }, reset).context;
  expect(context(844)).toMatchObject({ percent: 84, warning: false });
  expect(context(846)).toMatchObject({ percent: 85, warning: true });
  expect(context(850)).toMatchObject({ percent: 85, warning: true });
  expect(context(1100)?.percent).toBe(100);
});

it("flags windows at 90% used or 25 points ahead of even pace", () => {
  const risks = (used_percent: number, elapsedPercent: number) =>
    meter({ usage: [{ ...window, used_percent }] }, reset - (100 - elapsedPercent) * 180000).risks;
  expect(risks(89.4, 80)).toHaveLength(0);
  expect(risks(89.6, 80)).toMatchObject([{ percent: 90 }]);
  expect(risks(90, 80)).toHaveLength(1);
  expect(risks(74, 50)).toHaveLength(0);
  expect(risks(75, 50)).toHaveLength(1);
  expect(risks(99, 100)).toHaveLength(0);
});

it("places the tick within the window and describes both sides of even pace", () => {
  expect(reading(window, reset - 20000000)).toMatchObject({ tick: 0, pace: "ahead of pace" });
  expect(reading(window, reset - 9000000)).toMatchObject({ tick: 50, pace: "even pace" });
  expect(reading(window, reset - 4500000)).toMatchObject({ tick: 75, pace: "behind pace" });
});

it("shows a countdown under a day, a local day and time further out, and reset after expiry", () => {
  expect(reading(window, reset - 8040000)).toMatchObject({
    short: "5h",
    until: "2h 14m",
    reset: "resets in 2h 14m",
  });
  expect(reading({ ...window, interval_seconds: 604800 }, reset - 86400000)).toMatchObject({
    label: "Weekly",
    until: "Thu 09:00",
    reset: "resets Thu 09:00",
  });
  expect(reading(window, reset)).toMatchObject({ kind: "reset" });
});

it("ages the received usage update by whole minutes", () => {
  const time = new Date(reset).toISOString();
  expect(usageAge(time, reset + 59999)).toBe("updated just now");
  expect(usageAge(time, reset + 60000)).toBe("updated 1 min ago");
  expect(usageAge(time, reset + 3600000)).toBe("updated 1h ago");
});
