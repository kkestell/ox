// Mirrors the tool tests of OxKit's WireTests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { apply, toolDetail, transcriptOf } from "./src/snapshot.ts";
import { firstLine, toolLabel, toolSummary, toolSymbol } from "./src/toolInput.ts";

const ox = JSON.parse(
  readFileSync(new URL("../../../internal/server/testdata/fixtures/harness.jsonl", import.meta.url), "utf8").split(
    "\n",
  )[0],
).result.ox_tools;

// row is the tool a tool_use update of the tool name with input builds.
function row(tool_name, input) {
  const transcript = transcriptOf();
  apply(transcript, { type: "tool_use", tool_use_id: "t", tool_name, input });
  return transcript.rows.at(-1).tool;
}

test("a large tool input keeps a compact input with its label and summary", () => {
  const content = `\n${"x".repeat(1 << 20)}`;
  const tool = row("Write", { content, file_path: "/tmp/a.txt", nested: { deep: [1, 2] } });
  assert.deepEqual(tool.input, { content: "x".repeat(120), file_path: "/tmp/a.txt" });
  assert.equal(toolLabel(tool.tool, ox), "Write");
  assert.equal(toolSummary(tool.tool, tool.input, ox), "/tmp/a.txt");
});

// Only a call that may be send_message keeps its to and text whole.
test("large text of another tool is compacted", () => {
  const text = `\n${"x".repeat(1 << 20)}`;
  assert.deepEqual(row("mcp__other__post", { to: "a\nb", text }).input, { to: "a", text: "x".repeat(120) });
  assert.deepEqual(row("mcp__other__send_message", { to: "a\nb", text }).input, { to: "a\nb", text });
});

// A row's summary is the same line its compact input keeps.
test("the summary of a line indented past the cut is its text", () => {
  const tool = row("Odd", { note: `${" ".repeat(120)}text` });
  assert.deepEqual(tool.input, { note: "text" });
  assert.equal(toolSummary(tool.tool, tool.input, ox), "text");
});

for (const [name, input, label, summary] of [
  ["mcp__ox__create_session", { name: "n", title: "Plan it", brief: "b" }, "CreateSession", "Plan it"],
  ["create_top_level_session", { title: "Top" }, "CreateTopLevelSession", "Top"],
  ["mcp__ox__list_sessions", {}, "ListSessions", ""],
  ["mcp__ox__archive_session", { session_id: "abc" }, "ArchiveSession", "abc"],
  ["view_image", { path: "/tmp/a.png" }, "View", "/tmp/a.png"],
  ["mcp__other__tool", { zeta: "z", alpha: 1, beta: "b" }, "mcp__other__tool", "b"],
  ["Grep", { pattern: "p".repeat(200) }, "Grep", "p".repeat(120)],
]) {
  test(`${name} shows as ${label}`, () => {
    const tool = row(name, input);
    assert.equal(toolLabel(tool.tool, ox), label);
    assert.equal(toolSummary(tool.tool, tool.input, ox), summary);
    assert.equal(toolDetail(tool, ox), undefined);
  });
}

// A tool's symbol follows its label, so Ur's and Pi's tools take Claude
// Code's, and a tool without one takes the generic symbol.
for (const [name, symbol] of [
  ["Read", "doc.text"],
  ["read", "doc.text"],
  ["find", "folder"],
  ["mcp__ox__send_message", "paperplane"],
  ["mcp__other__tool", "wrench.and.screwdriver"],
]) {
  test(`${name} shows ${symbol}`, () => {
    assert.equal(toolSymbol(name, ox), symbol);
  });
}

for (const [name, input, summary] of [
  ["Bash", { description: "List", command: "ls" }, "List"],
  ["Bash", { description: " \n", command: "ls" }, "ls"],
  ["Bash", { command: "ls" }, "ls"],
  ["Bash", { command: "cd x\nmake" }, "cd x"],
  ["shell", { command: "go test ./..." }, "go test ./..."],
  ["bash", { command: "make" }, "make"],
]) {
  test(`shell call ${name} ${JSON.stringify(input)} carries its command`, () => {
    const tool = row(name, input);
    assert.equal(toolLabel(tool.tool, ox), "Bash");
    assert.equal(toolSymbol(tool.tool, ox), "terminal");
    assert.equal(toolSummary(tool.tool, tool.input, ox), summary);
    assert.deepEqual(toolDetail(tool, ox), { kind: "shell", shell: { command: input.command } });
  });
}

for (const [name, input, summary, text] of [
  ["mcp__ox__send_message", { to: "abc", text: "\n  \nhello\nworld" }, "hello", "\n  \nhello\nworld"],
  ["send_message", { text: "hi", to: "abc" }, "hi", "hi"],
]) {
  test(`sent message ${name} carries its recipient and text`, () => {
    const tool = row(name, input);
    assert.equal(toolLabel(tool.tool, ox), "SendMessage");
    assert.equal(toolSummary(tool.tool, tool.input, ox), summary);
    assert.deepEqual(toolDetail(tool, ox), { kind: "message", message: { to: "abc", text } });
  });
}

test("Ur's and Pi's tools take Claude Code's names", () => {
  for (const [name, label] of [
    ["shell", "Bash"],
    ["bash", "Bash"],
    ["read", "Read"],
    ["edit", "Edit"],
    ["write", "Write"],
    ["grep", "Grep"],
    ["find", "Glob"],
    ["ls", "LS"],
    ["view_image", "View"],
  ]) {
    assert.equal(toolLabel(name, ox), label);
  }
});

test("a first line is trimmed, nonblank, and at most 120 characters", () => {
  assert.equal(firstLine("\r\n \t\n  hello  \nworld"), "hello");
  assert.equal(firstLine("é".repeat(130)), "é".repeat(120));
  assert.equal(firstLine(`${"a".repeat(119)} b`), "a".repeat(119));
  assert.equal(firstLine(" \n "), "");
});
