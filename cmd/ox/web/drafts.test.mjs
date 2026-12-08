import assert from "node:assert/strict";
import { test } from "node:test";
import { changes, draftsKey, entryOf, parseEntries, saveDrafts } from "./src/drafts.ts";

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
  const saved = [entry, { ...entry, id: "2", text: "" }];
  assert.deepEqual(parseEntries(JSON.stringify(saved)), saved);
});

test("parseEntries discards malformed entries", () => {
  for (const raw of [null, "not json", '{"a":1}']) assert.deepEqual(parseEntries(raw), []);
  const saved = [
    null,
    1,
    { ...entry, id: 1 },
    { ...entry, form: { ...form, worktree: "yes" } },
    { ...entry, images: [2] },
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
  const text = { ...entry, images: [] };
  await saveDrafts([text]);
  assert.deepEqual(parseEntries(stored.get(draftsKey)), [text]);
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

test("saving a draft records only its image IDs and writes new image bytes", () => {
  const image = { id: "image", data: new Uint8Array([1, 2, 3]) };
  const newImage = { id: "new", data: new Uint8Array([4, 5, 6]) };
  const draft = { ...entry, images: [image] };
  assert.deepEqual(entryOf(draft), entry);
  assert.deepEqual(changes([draft], ["image"]), { write: [], remove: [] });
  assert.deepEqual(changes([{ ...draft, images: [image, newImage] }], ["image", "removed"]), {
    write: [newImage],
    remove: ["removed"],
  });
  assert.deepEqual(changes([], ["image"]), { write: [], remove: ["image"] });
});
