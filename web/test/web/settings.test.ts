import { expect, test } from "bun:test";
import {
  keyOf,
  matches,
  opened,
  rowsOf,
  type Settings,
  type Ticked,
  toggleEffort,
  toggleModel,
} from "../../src/web/settings";
import type { ChildModel } from "../../src/shared/urd";

const child = (id: string, ...efforts: string[]): ChildModel => ({
  harness: "pi",
  id,
  name: id.toUpperCase(),
  efforts: efforts.map((value) => ({ value, name: value })),
});

const plain = child("plain");
const deep = child("deep", "low", "high");
const gone = child("gone", "low");

test("models saved before come first, at every effort offered now, and one no longer offered stays to untick", () => {
  const saved = [gone, child("deep", "high"), { ...plain, harness: "claude" }];
  const asking: Settings = { ...opened(1, ["pi"]), saved };
  expect(rowsOf(asking, "pi")).toEqual([
    { model: gone, gone: false },
    { model: child("deep", "high"), gone: false },
  ]);
  const offers = new Map([
    ["pi", { state: "offered", models: [plain, deep] } as const],
  ]);
  expect(rowsOf({ ...asking, offers }, "pi")).toEqual([
    { model: gone, gone: true },
    { model: deep, gone: false },
    { model: plain, gone: false },
  ]);
});

test("a model ticks at every effort, keeps their order, and unticks without its last", () => {
  const none: Ticked = new Map();
  const efforts = (ticked: Ticked) =>
    ticked.get(keyOf(deep))?.efforts.map(({ value }) => value);
  const all = toggleModel(none, deep);
  expect(efforts(all)).toEqual(["low", "high"]);
  const high = toggleEffort(all, deep, "low");
  expect(efforts(high)).toEqual(["high"]);
  expect(efforts(toggleEffort(high, deep, "low"))).toEqual(["low", "high"]);
  expect(toggleEffort(high, deep, "high").size).toBe(0);
  expect(toggleModel(high, deep).size).toBe(0);
  // One that takes no effort ticks alone.
  expect([...toggleModel(none, plain).values()]).toEqual([plain]);
});

test("a filter finds each of its words in a model's name or ID", () => {
  const model = { ...child("openrouter/z-ai/glm-5"), name: "GLM 5" };
  for (const filter of ["", "glm", "openrouter glm", " GLM  5 "])
    expect(matches(model, filter)).toBe(true);
  expect(matches(model, "glm openai")).toBe(false);
});
