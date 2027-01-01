import { expect, test } from "bun:test";
import type { Setting } from "../../src/shared/oxd";
import {
  contextOf,
  limitAt,
  limitName,
  limitsOf,
  shortest,
} from "../../src/web/usage";

const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;

/** A 5-hour limit `used` percent used, with `left` seconds left, at time 0. */
const at = (used: number, left: number) =>
  limitAt({ seconds: 5 * hour, used, resets: left * 1000 }, 0);

test("a session shows the subscription that pays for its model", () => {
  const limits = (used: number) => [{ seconds: hour, used, resets: 1 }];
  const usage = [
    { harness: "claude", models: "", limits: limits(1) },
    { harness: "ox", models: "openai/", limits: limits(2) },
    { harness: "ox", models: "opencode-go/", limits: limits(3) },
  ];
  const on = (value: string): Setting[] => [
    { id: "model", name: "Model", value, choices: [] },
  ];
  const used = (...args: [string, Setting[], Record<string, string>?]) =>
    limitsOf(usage, ...args)?.[0]?.used;
  expect(used("claude", on("opus"))).toBe(1);
  expect(used("claude", [])).toBe(1);
  expect(used("ox", on("openai/gpt"))).toBe(2);
  expect(used("ox", on("openai/gpt"), { model: "opencode-go/glm" })).toBe(3);
  expect(used("ox", on("openrouter/openai/gpt"))).toBeUndefined();
  expect(used("ox", [])).toBeUndefined();
});

test("the share of the context used is hidden while another model is chosen", () => {
  const used = (pending: Record<string, string>) =>
    contextOf({ context: 42, pending });
  expect(used({})).toBe(42);
  expect(used({ effort: "high" })).toBe(42);
  expect(used({ model: "opus" })).toBeNull();
});

test("a limit is named for its length", () => {
  const name = (seconds: number) => limitName({ seconds, used: 0, resets: 0 });
  expect([5 * hour, 7 * day, 30 * day].map(name)).toEqual(["5h", "7d", "30d"]);
});

test("the shortest limit is found in any order", () => {
  const limit = (seconds: number) => ({ seconds, used: 0, resets: 0 });
  expect(shortest([limit(7 * day), limit(5 * hour)])?.seconds).toBe(5 * hour);
  expect(shortest([])).toBeUndefined();
});

test("pace compares use with the time gone", () => {
  const half = 2.5 * hour;
  const paces = [25, 26, 40, 41, 59, 60, 74, 75].map(
    (used) => at(used, half)?.pace,
  );
  expect(paces).toEqual([
    "very-under",
    "under",
    "under",
    "even",
    "even",
    "over",
    "over",
    "very-over",
  ]);
  expect(at(0, half)?.elapsed).toBe(50);
  // The provider's clock can be ahead of this one.
  expect(at(0, 6 * hour)?.elapsed).toBe(0);
});

test("the time left has two units, and at least a minute", () => {
  const left = (seconds: number) => at(0, seconds)?.left;
  expect(left(6 * day + 9 * hour + minute)).toBe("6d 9h");
  expect(left(hour + 44 * minute + 59)).toBe("1h 44m");
  expect(left(2 * day + 5 * minute)).toBe("2d");
  expect(left(1)).toBe("1m");
});

test("a limit past its reset has no reading", () => {
  expect(at(80, 0)).toBeNull();
});
