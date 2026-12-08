import assert from "node:assert/strict";
import { test } from "node:test";
import { nextDraftSlot, parseEntries } from "./src/drafts.ts";

const form = {
  workspace_id: "w",
  harness: "claude",
  model: "haiku",
  effort: "low",
  permission_mode: "manual",
  worktree: false,
};
const entry = { id: "draft-1", form, text: "hi" };

test("parseEntries keeps well-formed drafts in order", () => {
  const saved = [entry, { ...entry, id: "draft-2", text: "" }];
  assert.deepEqual(parseEntries(saved), saved);
});

test("parseEntries discards malformed entries", () => {
  for (const raw of [null, "not a list", { a: 1 }]) assert.deepEqual(parseEntries(raw), []);
  const saved = [null, 1, { ...entry, id: 1 }, { ...entry, form: { ...form, worktree: "yes" } }, entry];
  assert.deepEqual(parseEntries(saved), [entry]);
});

test("history slots are not reused", (t) => {
  const stored = new Map();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete globalThis.localStorage;
  });
  assert.equal(nextDraftSlot(), "draft-1");
  assert.equal(nextDraftSlot(), "draft-2");
});
