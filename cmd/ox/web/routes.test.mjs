import assert from "node:assert/strict";
import { test } from "node:test";
import {
  depth,
  macBack,
  none,
  parent,
  parseRoute,
  pushes,
  routeHash,
  selectionOf,
  sessionRoute,
} from "./src/routes.ts";

const files = { kind: "session", id: "s1", view: { kind: "files" } };
const file = { kind: "session", id: "s1", view: { kind: "file", path: "internal/a b.go" } };
const draft = { kind: "draft", workspaceId: "w1" };

test("each route survives its hash", () => {
  for (const route of [none, sessionRoute("s1"), files, file, draft]) {
    assert.deepEqual(parseRoute(routeHash(route)), route);
  }
});

test("a bare session ID names its transcript", () => {
  assert.deepEqual(parseRoute("#Fs1aB2cDe3f"), sessionRoute("Fs1aB2cDe3f"));
  assert.equal(routeHash(sessionRoute("Fs1aB2cDe3f")), "#Fs1aB2cDe3f");
});

test("an empty or malformed hash names no route", () => {
  assert.deepEqual(parseRoute(""), none);
  assert.deepEqual(parseRoute("#"), none);
  assert.deepEqual(parseRoute("#%E0%A4%A"), none);
  assert.deepEqual(parseRoute("#new"), none);
});

test("an unknown level names the session's transcript", () => {
  assert.deepEqual(parseRoute("#s1/other"), sessionRoute("s1"));
});

test("the stack runs sidebar, session, files, file", () => {
  assert.deepEqual([none, sessionRoute("s1"), files, file, draft].map(depth), [0, 1, 2, 3, 1]);
  assert.deepEqual(parent(file), files);
  assert.deepEqual(parent(files), sessionRoute("s1"));
  assert.deepEqual(parent(sessionRoute("s1")), none);
  assert.deepEqual(parent(draft), none);
});

test("a route pushed onto the one before adds a history entry", () => {
  assert.equal(pushes(none, sessionRoute("s1")), true);
  assert.equal(pushes(none, draft), true);
  assert.equal(pushes(sessionRoute("s1"), files), true);
  assert.equal(pushes(sessionRoute("s1"), file), true);
  assert.equal(pushes(files, file), true);
});

test("a move sideways or back replaces the history entry", () => {
  assert.equal(pushes(sessionRoute("s1"), sessionRoute("s2")), false);
  assert.equal(pushes(sessionRoute("s1"), draft), false);
  assert.equal(pushes(sessionRoute("s2"), file), false);
  assert.equal(pushes(file, files), false);
  assert.equal(pushes(file, { ...file, view: { kind: "file", path: "b" } }), false);
});

test("the sidebar selects a session whatever level of it shows", () => {
  assert.deepEqual(selectionOf(file), sessionRoute("s1"));
  assert.deepEqual(selectionOf(draft), draft);
});

test("the Mac's Back goes from a file to the transcript", () => {
  assert.deepEqual(macBack(file), sessionRoute("s1"));
});
