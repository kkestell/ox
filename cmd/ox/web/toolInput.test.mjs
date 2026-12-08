import assert from "node:assert/strict";
import { test } from "node:test";
import {
  toolLabel as label,
  sentMessageOf as sentMessage,
  stringFields,
  toolSummary as summary,
} from "./src/toolInput.ts";

const ox = {
  server: "ox",
  names: ["list_models", "list_sessions", "send_message", "read_session", "create_session", "create_top_level_session"],
};
const toolLabel = (tool) => label(tool, ox);
const toolSummary = (tool, input) => summary(tool, stringFields(input), ox);
const sentMessageOf = (tool) => sentMessage(tool, ox);

test("Ur's shell shows as Bash and its view_image as View", () => {
  assert.equal(toolLabel("shell"), "Bash");
  assert.equal(toolLabel("view_image"), "View");
});

test("Ox's tools show their names in PascalCase and other tools show as they arrive", () => {
  for (const [name, label] of [
    ["list_models", "ListModels"],
    ["list_sessions", "ListSessions"],
    ["send_message", "SendMessage"],
    ["read_session", "ReadSession"],
    ["create_session", "CreateSession"],
    ["create_top_level_session", "CreateTopLevelSession"],
    ["mcp__ox__list_models", "ListModels"],
    ["mcp__ox__list_sessions", "ListSessions"],
    ["mcp__ox__send_message", "SendMessage"],
    ["mcp__ox__read_session", "ReadSession"],
    ["mcp__ox__create_session", "CreateSession"],
    ["mcp__ox__create_top_level_session", "CreateTopLevelSession"],
    ["Bash", "Bash"],
    ["mcp__context7__query-docs", "mcp__context7__query-docs"],
  ]) {
    assert.equal(toolLabel(name), label);
  }
});

test("a call is summarized by the field that says what it does", () => {
  assert.equal(toolSummary("mcp__ox__send_message", { to: "abc", text: "hello there" }), "hello there");
  assert.equal(toolSummary("mcp__ox__create_session", { name: "n", title: "Review: F2", message: "go" }), "Review: F2");
  assert.equal(
    toolSummary("mcp__ox__create_top_level_session", { message: "go", title: "Fix the retry", workspace: "/w" }),
    "Fix the retry",
  );
  assert.equal(toolSummary("mcp__ox__read_session", { to: "abc", cursor: 3 }), "abc");
  assert.equal(toolSummary("Bash", { command: "ls", description: "list" }), "list");
});

test("Ur's calls to Ox's tools are summarized as Claude's are", () => {
  assert.equal(toolSummary("send_message", { to: "abc", text: "hello there" }), "hello there");
  assert.equal(toolSummary("create_session", { name: "n", title: "Review: F2", message: "go" }), "Review: F2");
  assert.equal(
    toolSummary("create_top_level_session", { message: "go", title: "Fix the retry", workspace: "/w" }),
    "Fix the retry",
  );
  assert.equal(toolSummary("shell", { command: "ls" }), "ls");
});

test("a call with an empty input has no summary", () => {
  assert.equal(toolSummary("mcp__ox__list_sessions", {}), "");
  assert.equal(toolSummary("Bash", {}), "");
});

test("a call's summary is the first nonblank line of its subject", () => {
  assert.equal(toolSummary("mcp__ox__send_message", { to: "abc", text: "\n\nhello\nmore" }), "hello");
});

test("a send_message call from either harness yields its recipient and text", () => {
  for (const name of ["send_message", "mcp__ox__send_message"]) {
    assert.deepEqual(sentMessageOf({ name, input: { to: "a", text: "hi" } }), { to: "a", text: "hi" });
  }
  assert.deepEqual(
    sentMessageOf({ name: "send_message", input: { to: "a", text: "hi" }, result: { is_error: false } }),
    {
      to: "a",
      text: "hi",
    },
  );
  assert.equal(sentMessageOf({ name: "send_message", input: { to: "a" } }), undefined);
  assert.equal(sentMessageOf({ name: "read_session", input: { to: "a", text: "hi" } }), undefined);
});

test("a send_message call that failed or was stopped is not a sent message", () => {
  const input = { to: "a", text: "hi" };
  assert.equal(sentMessageOf({ name: "send_message", input, result: { is_error: true } }), undefined);
  assert.equal(sentMessageOf({ name: "send_message", input, stopped: true }), undefined);
});
