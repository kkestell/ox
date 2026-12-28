import { expect, test } from "bun:test";
import {
  blankServer,
  type Chosen,
  drafted,
  formOf,
  keyOf,
  rowsOf,
  type Ticked,
  toggleEffort,
  toggleModel,
} from "../../src/web/settings";
import type { HarnessModel } from "../../src/shared/oxd";

const child = (id: string, ...efforts: string[]): HarnessModel => ({
  harness: "ox",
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
  expect(rowsOf(chosen, { state: "asking" }, "ox")).toEqual([
    { model: gone, gone: false },
    { model: child("deep", "high"), gone: false },
  ]);
  const offer = { state: "offered", models: [plain, deep] } as const;
  expect(rowsOf(chosen, offer, "ox")).toEqual([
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

test("an edited server keeps the values not typed again and drops blank lines", () => {
  const form = formOf({
    name: "old",
    command: "run",
    args: ["a", "b"],
    env: ["KEPT", "NEW"],
    on: true,
  });
  expect(form.args).toBe("a\nb");
  const [kept, changed] = form.variables;
  if (!kept || !changed) throw new Error("expected two variables");
  const variables = [
    kept,
    { ...changed, value: "red" },
    { name: " ", value: "", saved: false },
  ];
  const args = "-y\n\n some package\n";
  expect(drafted({ ...form, name: " probe ", args, variables })).toEqual({
    name: "probe",
    command: "run",
    args: ["-y", "some package"],
    env: { KEPT: null, NEW: "red" },
  });
  expect(drafted(blankServer).args).toEqual([]);
});
