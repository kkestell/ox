import { expect, test } from "bun:test";
import {
  type Chosen,
  keyOf,
  rowsOf,
  type Ticked,
  toggleEffort,
  toggleModel,
} from "../../src/web/settings";
import type { HarnessModel } from "../../src/shared/urd";

const child = (id: string, ...efforts: string[]): HarnessModel => ({
  harness: "ur",
  id,
  name: id.toUpperCase(),
  efforts: efforts.map((value) => ({ value, name: value })),
});

const plain = child("plain");
const deep = child("deep", "low", "high");
const gone = child("gone", "low");

test("models saved before come first, at every effort offered now, and one no longer offered stays to untick", () => {
  const saved = [gone, child("deep", "high"), { ...plain, harness: "claude" }];
  const chosen: Chosen = {
    saved,
    ticked: new Map(),
    saving: false,
    error: null,
  };
  expect(rowsOf(chosen, { state: "asking" }, "ur")).toEqual([
    { model: gone, gone: false },
    { model: child("deep", "high"), gone: false },
  ]);
  const offer = { state: "offered", models: [plain, deep] } as const;
  expect(rowsOf(chosen, offer, "ur")).toEqual([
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
