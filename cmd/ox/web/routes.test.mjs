import assert from "node:assert/strict";
import { test } from "node:test";
import { depth, none, parent, parseRoute, routeHash, sessionRoute, trail } from "./src/routes.ts";

const files = { kind: "session", id: "s1", view: { kind: "files" } };
const file = { kind: "session", id: "s1", view: { kind: "file", path: "internal/a b.go" } };
const draft = { kind: "draft", workspaceId: "w1" };

test("each route survives its hash", () => {
  for (const route of [
    none,
    sessionRoute("s1"),
    files,
    file,
    draft,
    { ...file, view: { kind: "file", path: "a%20#?.txt" } },
  ]) {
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

test("a direct link has all the ancestors of its route", () => {
  assert.deepEqual(trail(file), [none, sessionRoute("s1"), files, file]);
  assert.deepEqual(trail(draft), [none, draft]);
  assert.deepEqual(trail(none), [none]);
});
