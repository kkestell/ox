import assert from "node:assert/strict";
import { test } from "node:test";
import { commandOf } from "./src/keys.ts";

const press = (key, mods = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

test("Mac shortcuts take ⌘", () => {
  assert.equal(commandOf(press("O", { metaKey: true, shiftKey: true }), true), "newSession");
  assert.equal(commandOf(press(",", { metaKey: true }), true), "settings");
  assert.equal(commandOf(press("s", { metaKey: true, ctrlKey: true }), true), "toggleSidebar");
  assert.equal(commandOf(press("D", { metaKey: true, shiftKey: true }), true), "send");
  assert.equal(commandOf(press(".", { metaKey: true }), true), "stop");
  assert.equal(commandOf(press("Enter", { metaKey: true }), true), "allow");
  assert.equal(commandOf(press("Enter", { metaKey: true, shiftKey: true }), true), "deny");
  assert.equal(commandOf(press("d", { metaKey: true }), true), undefined);
  assert.equal(commandOf(press("a", { metaKey: true, ctrlKey: true }), true), "archive");
  assert.equal(commandOf(press("ArrowUp", { altKey: true }), true), "previousSession");
  assert.equal(commandOf(press("ArrowDown", { altKey: true }), true), "nextSession");
});

test("off the Mac, Control stands for ⌘", () => {
  assert.equal(commandOf(press(",", { ctrlKey: true }), false), "settings");
  assert.equal(commandOf(press(",", { metaKey: true }), false), undefined);
  assert.equal(commandOf(press("s", { ctrlKey: true, metaKey: true }), false), "toggleSidebar");
});

test("extra or missing modifiers give no command", () => {
  assert.equal(commandOf(press(","), true), undefined);
  assert.equal(commandOf(press(",", { metaKey: true, shiftKey: true }), true), undefined);
  assert.equal(commandOf(press("o", { metaKey: true }), true), undefined);
  assert.equal(commandOf(press("ArrowUp", { altKey: true, metaKey: true }), true), undefined);
});
