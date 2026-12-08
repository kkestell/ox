import assert from "node:assert/strict";
import { test } from "node:test";
import { choose, newSessionForm, offered, settingMenus, settleRepository } from "./src/newSession.ts";

const options = (...ids) => ids.map((id) => ({ id, name: id }));
const catalog = {
  harnesses: {
    claude: {
      models: [
        { id: "m", name: "M", efforts: options("low", "high") },
        { id: "n", name: "N", efforts: options("medium", "high") },
      ],
    },
    pi: { models: [{ id: "flat", name: "Flat", efforts: [] }] },
  },
  permission_modes: options("manual", "auto"),
};
const defaults = { harness: "claude", model: "m", effort: "high", permission_mode: "manual" };

test("choosing a model keeps an offered effort, otherwise takes the first or empty", () => {
  const form = newSessionForm("w", defaults);
  assert.equal(choose(form, "claude", "n", catalog).effort, "high");
  assert.equal(choose({ ...form, effort: "low" }, "claude", "n", catalog).effort, "medium");
  assert.deepEqual(choose(form, "pi", "flat", catalog), { ...form, harness: "pi", model: "flat", effort: "" });
});

test("offered checks every field against the catalog", () => {
  assert.equal(offered(defaults, catalog), true);
  for (const patch of [{ model: "gone" }, { effort: "gone" }, { harness: "gone" }, { permission_mode: "gone" }]) {
    assert.equal(offered({ ...defaults, ...patch }, catalog), false);
  }
  assert.equal(offered({ ...defaults, harness: "pi", model: "flat", effort: "" }, catalog), true);
  assert.equal(offered({ ...defaults, harness: "pi", model: "flat", effort: "high" }, catalog), false);
});

test("a setting menu shows held and in-flight settings with their own pending marks", () => {
  const settings = { model: "m", effort: "low", permission_mode: "manual" };
  const [model, effort, mode] = settingMenus(
    "claude",
    catalog,
    settings,
    { model: "n", effort: "medium" },
    { permission_mode: "auto" },
    true,
  );
  assert.deepEqual([model.current, effort.current, mode.current], ["n", "medium", "auto"]);
  assert.deepEqual([model.pending, effort.pending, mode.pending], [true, true, true]);
  assert.deepEqual(effort.choices, options("medium", "high"));
  const retired = settingMenus("pi", catalog, { ...settings, model: "flat" }, undefined, undefined, true);
  assert.equal(retired[1].enabled, false);
  assert.deepEqual(retired[1].choices, options("low"));
});

test("a superseded repository reply cannot settle the new probe after returning to the same workspace", () => {
  const first = { kind: "asking" };
  const returned = { kind: "asking" };
  assert.equal(settleRepository(returned, first, false), returned);
  assert.equal(settleRepository(returned, returned, true), true);
  assert.equal(settleRepository(true, first, false), true);
});
