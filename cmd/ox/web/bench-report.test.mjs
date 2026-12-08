import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetValue, median, validateResults } from "./bench/report.ts";

test("median and maximum have distinct budget semantics", () => {
  assert.equal(median([9, 1, 3]), 3);
  assert.equal(median([3, 1]), 2);
  assert.equal(budgetValue([0, 0, 1], "max"), 1);
  assert.equal(budgetValue([0, 0, 1], "median"), 0);
});

test("rejects absent, nonfinite and incomparable baseline samples", () => {
  for (const values of [[], [NaN], [null], [Infinity]]) assert.throws(() => median(values));
  const run = { machine: "M4", runs: 1, samples: { prose: { msPerUpdate: [1] } } };
  assert.throws(() => validateResults(run, { ...run, machine: "M3" }));
  assert.throws(() => validateResults(run, { ...run, samples: { prose: { other: [1] } } }));
  assert.throws(() => validateResults({ ...run, runs: 3 }));
});
