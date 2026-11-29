import assert from "node:assert/strict";
import { test } from "node:test";
import { apply } from "./src/snapshot.ts";

const empty = () => ({ settings: {}, entries: [], approvals: [], queued: [] });
const use = (id) => ({ type: "tool_use", tool_use_id: id, tool_name: "Bash", input: {} });
const done = (id) => ({ type: "tool_result", tool_use_id: id, result: { text: "", is_error: false } });
const result = { type: "result", result: { text: "", is_error: false } };
const tools = (session) =>
  Object.fromEntries(
    session.entries
      .filter((e) => e.kind === "tool")
      .map((e) => [e.id, e.result ? "done" : e.stopped ? "stopped" : "running"]),
  );

test("a result stops its turn's unfinished tools", () => {
  const session = empty();
  for (const u of [use("a"), done("a"), use("b"), result]) apply(session, u);
  assert.deepEqual(tools(session), { a: "done", b: "stopped" });
});

test("a tool started after a result runs until its own turn ends", () => {
  const session = empty();
  for (const u of [use("a"), result, use("b"), use("c"), done("b")]) apply(session, u);
  assert.deepEqual(tools(session), { a: "stopped", b: "done", c: "running" });
  apply(session, result);
  assert.deepEqual(tools(session), { a: "stopped", b: "done", c: "stopped" });
});

test("parking stops the unfinished tools since the last result", () => {
  const session = empty();
  for (const u of [use("a"), done("a"), result, use("b"), { type: "parked" }]) apply(session, u);
  assert.deepEqual(tools(session), { a: "done", b: "stopped" });
});

test("an exit stops the unfinished tools since the last exit", () => {
  const session = empty();
  for (const u of [use("a"), { type: "exited", error: "" }, use("b"), done("b"), use("c")]) apply(session, u);
  apply(session, { type: "exited", error: "" });
  assert.deepEqual(tools(session), { a: "stopped", b: "done", c: "stopped" });
});
