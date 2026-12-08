import assert from "node:assert/strict";
import { test } from "node:test";
import { changes, draftsKey, entryOf, nextDraftSlot, parseEntries, saveDrafts } from "./src/drafts.ts";

const form = {
  workspace_id: "w",
  harness: "claude",
  model: "haiku",
  effort: "low",
  permission_mode: "manual",
  worktree: false,
};
const entry = { id: "1", form, text: "hi", images: ["image"] };

test("parseEntries keeps well-formed drafts in order, including images", () => {
  const saved = [entry, { ...entry, id: "2", text: "", images: [1] }];
  assert.deepEqual(parseEntries(JSON.stringify(saved)), saved);
});

test("parseEntries discards malformed entries", () => {
  for (const raw of [null, "not json", '{"a":1}']) assert.deepEqual(parseEntries(raw), []);
  const saved = [
    null,
    1,
    { ...entry, id: 1 },
    { ...entry, form: { ...form, worktree: "yes" } },
    { ...entry, images: [{}] },
    entry,
  ];
  assert.deepEqual(parseEntries(JSON.stringify(saved)), [entry]);
});

test("text-only drafts save without opening image storage", async (t) => {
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
  const text = { ...entry, images: [] };
  await saveDrafts([text]);
  assert.deepEqual(parseEntries(stored.get(draftsKey)), [text]);
  await saveDrafts([]);
  assert.equal(nextDraftSlot(), "draft-2");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage unavailable");
      },
    },
  });
  await assert.rejects(saveDrafts([text]), /storage unavailable/);
});

test("saving a draft records storage keys and writes new image objects, even with equal bytes", () => {
  const image = new Uint8Array([1, 2, 3]);
  const newImage = image.slice();
  const keys = new WeakMap([[image, "image"]]);
  const draft = { ...entry, images: [image] };
  assert.deepEqual(entryOf(draft, keys), entry);
  assert.deepEqual(changes([draft], ["image"], keys), { write: [], remove: [] });
  assert.deepEqual(changes([{ ...draft, images: [image, newImage] }], ["image", 2], keys), {
    write: [newImage],
    remove: [2],
  });
  assert.deepEqual(changes([], ["image"], keys), { write: [], remove: ["image"] });
});
