import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionRoute } from "./src/routes.ts";
import {
  canAddWorkspace,
  canRename,
  confirmationText,
  folderOf,
  newSessionWorkspace,
  pairingAddress,
  title,
} from "./src/window.ts";

test("confirmations say what Ox.app's do", () => {
  assert.deepEqual(confirmationText({ kind: "destroy", id: "s", label: "Fix it" }), {
    title: "Delete “Fix it”?",
    message: "You can’t undo this action.",
    button: "Delete",
    destructive: true,
  });
  assert.deepEqual(confirmationText({ kind: "removeWorkspace", id: "w", name: "harbor" }), {
    title: "Remove “harbor”?",
    message: "The folder stays on disk.",
    button: "Remove",
    destructive: false,
  });
  assert.deepEqual(confirmationText({ kind: "archive", id: "s", label: "Fix it", reason: "worktree has changes" }), {
    title: "Archive “Fix it” anyway?",
    message: "The worktree has changes. Archiving deletes the worktree and this work. You can’t undo this action.",
    button: "Archive",
    destructive: true,
  });
});

test("Add Workspace takes only an absolute path", () => {
  assert.equal(canAddWorkspace("/Users/me/src"), true);
  assert.equal(canAddWorkspace("src"), false);
  assert.equal(canAddWorkspace(""), false);
});

test("Rename takes a title with more than whitespace", () => {
  assert.equal(canRename(" a "), true);
  assert.equal(canRename("  "), false);
});

test("the title names the file, draft, or session shown", () => {
  assert.equal(title({ kind: "none" }, undefined), "Ox");
  assert.equal(title({ kind: "draft", workspaceId: "w" }, undefined), "New Session");
  assert.equal(title(sessionRoute("s"), "Fix it"), "Fix it");
  assert.equal(title(sessionRoute("s"), undefined), "Ox");
  assert.equal(title({ kind: "session", id: "s", view: { kind: "file", path: "a/b/c.go" } }, "Fix it"), "c.go");
  assert.equal(folderOf("a/b/c.go"), "a/b");
  assert.equal(folderOf("c.go"), "");
});

test("a new session starts in the workspace asked for, else the selection's, else the first", () => {
  const shown = ["w1", "w2"];
  assert.equal(newSessionWorkspace(shown, "w2", "w1"), "w2");
  assert.equal(newSessionWorkspace(shown, undefined, "w2"), "w2");
  assert.equal(newSessionWorkspace(shown, undefined, undefined), "w1");
  assert.equal(newSessionWorkspace(shown, "gone", undefined), "w1");
  assert.equal(newSessionWorkspace([], undefined, undefined), undefined);
});

test("a pairing code's address is its host and port", () => {
  assert.equal(pairingAddress("ox://macbook-pro.local:9443?fingerprint=a&secret=b"), "macbook-pro.local:9443");
  assert.equal(pairingAddress("ox://[fd7a::1]:9443?fingerprint=a"), "fd7a::1:9443");
  assert.equal(pairingAddress("https://example.com:1"), undefined);
  assert.equal(pairingAddress("nonsense"), undefined);
});
