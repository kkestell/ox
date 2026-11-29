import assert from "node:assert/strict";
import { test } from "node:test";
import { offered, parseDrafts } from "./src/drafts.ts";

const choice = { harness: "claude", model: "haiku", effort: "low", permission_mode: "default" };

test("parseDrafts keeps well-formed drafts", () => {
  const saved = [
    { workspace_id: "w1", text: "hi", choice, worktree: false },
    { workspace_id: "w2", text: "yo", worktree: true },
  ];
  assert.deepEqual(parseDrafts(JSON.stringify(saved)), [
    { workspace_id: "w1", text: "hi", choice, worktree: false },
    { workspace_id: "w2", text: "yo", choice: undefined, worktree: true },
  ]);
});

test("parseDrafts discards what is malformed", () => {
  assert.deepEqual(parseDrafts(null), []);
  assert.deepEqual(parseDrafts("not json"), []);
  assert.deepEqual(parseDrafts('{"a":1}'), []);
  assert.deepEqual(parseDrafts(JSON.stringify([1, null, { workspace_id: 1, text: "", worktree: true }])), []);
  assert.deepEqual(parseDrafts(JSON.stringify([{ workspace_id: "w", text: "x", worktree: "yes" }])), []);
  const [draft] = parseDrafts(JSON.stringify([{ workspace_id: "w", text: "x", worktree: true, choice: { model: 1 } }]));
  assert.equal(draft.choice, undefined);
});

test("offered checks the catalog", () => {
  const harnesses = { claude: { models: [{ id: "haiku", name: "Haiku", efforts: [{ id: "low", name: "Low" }] }] } };
  const modes = [{ id: "default", name: "Default" }];
  assert.equal(offered(choice, harnesses, modes), true);
  assert.equal(offered({ ...choice, model: "opus" }, harnesses, modes), false);
  assert.equal(offered({ ...choice, effort: "high" }, harnesses, modes), false);
  assert.equal(offered({ ...choice, harness: "ur" }, harnesses, modes), false);
  assert.equal(offered({ ...choice, permission_mode: "auto" }, harnesses, modes), false);
});

test("offered takes an empty effort for a model with no effort levels", () => {
  const harnesses = { ur: { models: [{ id: "flat", name: "Flat", efforts: [] }] } };
  const modes = [{ id: "default", name: "Default" }];
  const flat = { harness: "ur", model: "flat", effort: "", permission_mode: "default" };
  assert.equal(offered(flat, harnesses, modes), true);
  assert.equal(offered({ ...flat, effort: "low" }, harnesses, modes), false);
});
