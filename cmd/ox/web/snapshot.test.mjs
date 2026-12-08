import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, awaitingOutput, promptTaken } from "./src/snapshot.ts";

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

const played = (updates) => {
  const session = empty();
  for (const u of updates) apply(session, u);
  return session;
};
const sent = { type: "prompt", message_id: "m", text: "hi" };

test("output is awaited after a prompt", () => {
  assert.equal(awaitingOutput(played([sent])), true);
});

test("output is not awaited while a reply or reasoning streams in", () => {
  assert.equal(awaitingOutput(played([sent, { type: "text_delta", text: "a" }])), false);
  assert.equal(awaitingOutput(played([sent, { type: "reasoning_delta", text: "a" }])), false);
});

test("output is awaited once every tool call has finished", () => {
  assert.equal(awaitingOutput(played([sent, use("a"), use("b"), done("b")])), false);
  assert.equal(awaitingOutput(played([sent, use("a"), use("b"), done("b"), done("a")])), true);
});

test("a stopped tool from an earlier turn does not hold output", () => {
  assert.equal(awaitingOutput(played([use("a"), result, sent])), true);
});

test("a prompt is taken from when the agent reports it until its turn ends", () => {
  assert.equal(promptTaken(played([])), false);
  assert.equal(promptTaken(played([sent, use("a")])), true);
  assert.equal(promptTaken(played([sent, result])), false);
  assert.equal(promptTaken(played([sent, { type: "exited", error: "x" }])), false);
});
