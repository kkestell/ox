import assert from "node:assert/strict";
import { test } from "node:test";
import { changesFiles, fileOrder, gitChanges } from "./src/files.ts";

const file = (path, status, added, removed) => ({ path, status, added, removed });
const plain = (record) => ({ ...record });

test("folders take their changed descendants' status", () => {
  const changes = gitChanges({
    files: [
      file("new/a.go", "added", 3, 0),
      file("new/deep/b.go", "added", 2, 0),
      file("mixed/old.go", "deleted", 0, 7),
      file("mixed/sub/c.go", "added", 1, 0),
      file("gone/x/y.go", "deleted", 0, 4),
      file("top.go", "modified", 5, 2),
    ],
  });
  assert.equal(changes.branch, undefined);
  assert.equal(changes.added, 11);
  assert.equal(changes.removed, 13);
  assert.deepEqual(plain(changes.statuses), {
    "new/a.go": "added",
    "new/deep/b.go": "added",
    "new/deep": "added",
    new: "added",
    "mixed/old.go": "deleted",
    "mixed/sub/c.go": "added",
    "mixed/sub": "added",
    mixed: "modified",
    "gone/x/y.go": "deleted",
    "gone/x": "deleted",
    gone: "deleted",
    "top.go": "modified",
  });
});

test("a file's own status wins over the folder above changed files", () => {
  const replaced = gitChanges({
    branch: "main",
    files: [
      file("a/b.go", "added", 1, 0),
      file("a", "deleted", 0, 2),
      file("c", "added", 1, 0),
      file("c/d.go", "deleted", 0, 1),
    ],
  });
  assert.deepEqual(plain(replaced.statuses), { a: "deleted", "a/b.go": "added", c: "added", "c/d.go": "deleted" });
});

test("a folder named for an object's property is a path like any other", () => {
  const changes = gitChanges({ files: [file("constructor/__proto__", "added", 1, 0)] });
  assert.deepEqual(plain(changes.statuses), { constructor: "added", "constructor/__proto__": "added" });
});

test("folders come first, then files, each by name as Finder orders them", () => {
  const entries = fileOrder([
    { name: "b.txt", folder: false },
    { name: "src", folder: true },
    { name: "a10.txt", folder: false },
    { name: "a9.txt", folder: false },
    { name: "Lib", folder: true },
  ]);
  assert.deepEqual(
    entries.map((e) => e.name),
    ["Lib", "src", "a9.txt", "a10.txt", "b.txt"],
  );
});

test("Finder ordering breaks ties in case, accent, and numeric spelling", () => {
  const names = ["á.txt", "A.txt", "a.txt", "a001.txt", "a01.txt", "a1.txt"];
  const entries = names.map((name) => ({ name, folder: false }));
  assert.deepEqual(
    fileOrder(entries).map((e) => e.name),
    ["a.txt", "A.txt", "á.txt", "a1.txt", "a01.txt", "a001.txt"],
  );
});

const toolResult = { type: "tool_result", tool_use_id: "t", result: { text: "", is_error: false } };
const state = (s) => ({ type: "state", state: s });

test("a tool result and the end of a running turn may change files, and a turn's start may not", () => {
  assert.equal(changesFiles(toolResult, "running"), true);
  assert.equal(changesFiles(state("idle"), "running"), true);
  assert.equal(changesFiles(state("running"), "idle"), false);
  assert.equal(changesFiles(state("idle"), "idle"), false);
});
