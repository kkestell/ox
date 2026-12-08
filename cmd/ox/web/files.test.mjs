import assert from "node:assert/strict";
import { test } from "node:test";
import { flush } from "solid-js";
import { createFileBrowser, fileOrder, gitChanges } from "./src/files.ts";

const file = (path, status, added, removed) => ({ path, status, added, removed });
const plain = (record) => ({ ...record });
// json is a value as JSON holds it, without the records' null prototypes.
const json = (v) => JSON.parse(JSON.stringify(v));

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

// harness is a file browser on a link whose requests wait in sent until a
// test answers them.
function harness() {
  const sent = [];
  // open holds the requests not yet answered.
  const open = new Set();
  let up = true;
  const ask = (method, session, path) =>
    new Promise((resolve) => {
      const request = {
        method,
        session,
        path,
        answer(outcome) {
          open.delete(request);
          resolve(outcome);
        },
      };
      open.add(request);
      sent.push(request);
    });
  const link = {
    connected: () => up,
    listFolder: (session, path) => ask("list_folder", session, path),
    readFile: (session, path) => ask("read_file", session, path),
    listChanges: (session) => ask("list_changes", session),
  };
  const browser = createFileBrowser(link);
  return {
    browser,
    state: browser.state,
    // take returns the requests sent since the last take.
    take: () => sent.splice(0),
    // drop loses the connection: every request in flight ends unanswered.
    drop() {
      up = false;
      sent.length = 0;
      for (const request of [...open]) request.answer({ kind: "lost" });
    },
    reconnect() {
      up = true;
      browser.connected();
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));
const value = (v) => ({ kind: "value", value: v });
const failed = (message) => ({ kind: "failed", message });
const methods = (requests) => requests.map((r) => `${r.method} ${r.path ?? ""}`.trim()).sort();
const toolResult = { type: "tool_result", tool_use_id: "t", result: { text: "", is_error: false } };
const state = (s) => ({ type: "state", state: s });

test("files list and read for the selected session", async () => {
  const h = harness();
  h.browser.show("one", false);
  assert.deepEqual(h.take(), [], "a hidden tree lists nothing");
  h.browser.show("one", true);
  const [root, changes] = h.take();
  assert.deepEqual([root.method, root.session, root.path], ["list_folder", "one", ""]);
  assert.deepEqual([changes.method, changes.session], ["list_changes", "one"]);
  root.answer(
    value([
      { name: "b.txt", folder: false },
      { name: "src", folder: true },
      { name: "a10.txt", folder: false },
      { name: "a9.txt", folder: false },
    ]),
  );
  changes.answer(failed("not a git repository"));
  await settled();
  assert.deepEqual(
    h.state.folders[""],
    value([
      { name: "src", folder: true },
      { name: "a9.txt", folder: false },
      { name: "a10.txt", folder: false },
      { name: "b.txt", folder: false },
    ]),
  );
  assert.deepEqual(h.state.changes, failed("not a git repository"));

  h.browser.setExpanded("src", true);
  const [src] = h.take();
  assert.equal(src.path, "src");
  src.answer(failed("permission denied"));
  await settled();
  assert.deepEqual(h.state.folders.src, failed("permission denied"));

  // A refresh lists the directory, each expanded folder, and the changes
  // again.
  h.browser.updated("one", toolResult, "running");
  const refreshed = h.take();
  assert.deepEqual(methods(refreshed), ["list_changes", "list_folder", "list_folder src"]);
  for (const r of refreshed) r.answer(r.method === "list_changes" ? value({ files: [] }) : value([]));
  await settled();
  assert.deepEqual(h.state.folders.src, value([]));
  assert.deepEqual(json(h.state.changes), value({ added: 0, removed: 0, statuses: {} }));

  h.browser.show("one", true, "b.txt");
  const [read] = h.take();
  assert.deepEqual([read.method, read.session, read.path], ["read_file", "one", "b.txt"]);
  read.answer(value("bee\n"));
  await settled();
  assert.deepEqual(h.state.file, { path: "b.txt", text: value("bee\n") });

  // A read for a file closed since finds nothing.
  h.browser.show("one", true, "a9.txt");
  const [stale] = h.take();
  h.browser.show("one", true, "a10.txt");
  const [current] = h.take();
  stale.answer(value("nine"));
  await settled();
  assert.deepEqual(h.state.file, { path: "a10.txt" });
  current.answer(value("ten"));
  await settled();
  assert.deepEqual(h.state.file, { path: "a10.txt", text: value("ten") });
  h.browser.show("one", true);
  flush();
  assert.equal(h.state.file, undefined);

  // A read pending at a lost connection is sent on the next.
  h.browser.show("one", true, "b.txt");
  assert.equal(h.take().length, 1);
  h.drop();
  await settled();
  h.reconnect();
  assert.deepEqual(methods(h.take()), ["read_file b.txt"]);

  // Selecting another session drops the files, and the shown tree lists the
  // new selection's.
  h.browser.show("two", true);
  flush();
  assert.deepEqual(plain(h.state.folders), {});
  assert.deepEqual(plain(h.state.expanded), {});
  assert.equal(h.state.file, undefined);
  assert.equal(h.state.changes, undefined);
  const selected = h.take();
  assert.deepEqual(methods(selected), ["list_changes", "list_folder"]);
  assert.ok(selected.every((r) => r.session === "two"));
});

test("refreshes asked for while a listing is in flight send it once more when it settles", async () => {
  const h = harness();
  h.browser.show("one", true);
  const first = h.take();
  for (let i = 0; i < 3; i++) h.browser.updated("one", toolResult, "running");
  assert.deepEqual(h.take(), []);
  const files = [file("src/a.go", "added", 3, 0), file("src/b.go", "modified", 1, 1)];
  const answer = (r) => r.answer(r.method === "list_changes" ? value({ branch: "ox/x", files }) : value([]));
  for (const r of first) answer(r);
  await settled();
  const second = h.take();
  assert.deepEqual(methods(second), ["list_changes", "list_folder"]);
  assert.deepEqual(json(h.state.changes), {
    kind: "value",
    value: {
      branch: "ox/x",
      added: 4,
      removed: 1,
      statuses: { "src/a.go": "added", "src/b.go": "modified", src: "modified" },
    },
  });

  for (const r of second) answer(r);
  await settled();
  h.browser.updated("one", toolResult, "running");
  assert.deepEqual(
    methods(h.take()),
    ["list_changes", "list_folder"],
    "the follow-ups settled, so a refresh sends anew",
  );
});

test("one changes listing runs at a time, across sessions", async () => {
  const h = harness();
  h.browser.show("one", true);
  const listing = h.take().find((r) => r.method === "list_changes");
  assert.equal(listing.session, "one");

  h.browser.show("two", true);
  assert.deepEqual(methods(h.take()), ["list_folder"]);
  listing.answer(value({ files: [file("a", "added", 1, 0)] }));
  await settled();
  const [current] = h.take();
  assert.deepEqual([current.method, current.session], ["list_changes", "two"]);
  assert.equal(h.state.changes, undefined, "the other session's listing is ignored");
});

test("returning to a session ignores changes listed before leaving it", async () => {
  const h = harness();
  h.browser.show("one", true);
  const listing = h.take().find((r) => r.method === "list_changes");
  h.browser.show("two", true);
  h.take();
  h.browser.show("one", true);
  h.take();
  listing.answer(value({ branch: "old", files: [] }));
  await settled();
  assert.equal(h.state.changes, undefined);
  const [current] = h.take();
  assert.equal(current.session, "one");
  current.answer(value({ branch: "new", files: [] }));
  await settled();
  assert.equal(h.state.changes.value.branch, "new");
});

test("a hidden tree lists nothing, while a file read is still sent", () => {
  const h = harness();
  h.browser.show("one", false);
  h.browser.updated("one", toolResult, "running");
  h.browser.updated("one", state("running"), "idle");
  h.browser.updated("one", state("idle"), "running");
  h.browser.show("one", false, "a.txt");
  assert.deepEqual(methods(h.take()), ["read_file a.txt"]);

  h.browser.show("one", true, "a.txt");
  assert.deepEqual(methods(h.take()), ["list_changes", "list_folder"]);
});

test("hiding the tree drops the refreshes asked for meanwhile, and a reconnect sends none of them", async () => {
  const h = harness();
  h.browser.show("one", true);
  const first = h.take();
  h.browser.updated("one", toolResult, "running");
  h.browser.show("one", false);
  for (const r of first) r.answer(r.method === "list_changes" ? value({ files: [] }) : value([]));
  await settled();
  h.browser.show("one", false, "a.txt");
  assert.deepEqual(methods(h.take()), ["read_file a.txt"], "no follow-up listing was sent");

  h.browser.show("one", true, "a.txt");
  assert.equal(h.take().length, 2);
  h.browser.show("one", false, "a.txt");
  h.drop();
  await settled();
  h.reconnect();
  assert.deepEqual(methods(h.take()), ["read_file a.txt"]);
});

test("a shown tree's listings the lost connection cut off are sent on the next", async () => {
  const h = harness();
  h.browser.show("one", true);
  assert.equal(h.take().length, 2);
  h.drop();
  await settled();
  h.browser.setExpanded("src", true);
  assert.deepEqual(h.take(), [], "nothing is sent while the link is down");
  h.reconnect();
  assert.deepEqual(methods(h.take()), ["list_changes", "list_folder", "list_folder src"]);
});

test("a tool result and the end of a running turn refresh the shown tree, and a turn's start does not", async () => {
  const h = harness();
  h.browser.show("one", true);
  for (const r of h.take()) r.answer(r.method === "list_changes" ? value({ files: [] }) : value([]));
  await settled();
  h.browser.updated("one", toolResult, "running");
  const afterTool = h.take();
  assert.deepEqual(methods(afterTool), ["list_changes", "list_folder"]);
  for (const r of afterTool) r.answer(r.method === "list_changes" ? value({ files: [] }) : value([]));
  await settled();

  h.browser.updated("one", state("running"), "idle");
  assert.deepEqual(h.take(), []);
  h.browser.updated("two", state("idle"), "running");
  assert.deepEqual(h.take(), [], "another session's turn refreshes nothing");
  h.browser.updated("one", state("idle"), "running");
  assert.deepEqual(methods(h.take()), ["list_changes", "list_folder"]);
});

test("closing a folder keeps its listing, and reopening it lists it again", async () => {
  const h = harness();
  h.browser.show("one", true);
  h.take();
  h.browser.setExpanded("src", true);
  const [src] = h.take();
  src.answer(value([{ name: "a.txt", folder: false }]));
  await settled();
  h.browser.setExpanded("src", false);
  flush();
  assert.equal(h.state.expanded.src, undefined);
  assert.deepEqual(h.state.folders.src, value([{ name: "a.txt", folder: false }]));
  h.browser.setExpanded("src", true);
  assert.deepEqual(methods(h.take()), ["list_folder src"]);
});
