// Mirrors OxKit's TranscriptTests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { apply, excerpt, gapAbove, sentMessage, toolDetail, toolStatus, transcriptOf } from "./src/snapshot.ts";

// fixture is the JSON lines of one of OxKit's test fixtures.
const fixture = (name) =>
  readFileSync(new URL(`../../../internal/server/testdata/fixtures/${name}`, import.meta.url), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const ox = fixture("harness.jsonl")[0].result.ox_tools;

const built = (updates) => {
  const transcript = transcriptOf();
  for (const update of updates) apply(transcript, update);
  return transcript;
};

const kinds = (rows) => rows.map((row) => row.kind);
const tools = (rows) => rows.filter((row) => row.kind === "tool").map((row) => row.tool.outcome);
const toolImages = (rows) => rows.filter((row) => row.kind === "tool").map((row) => row.tool.images);
// shape is a row without its id.
const shape = ({ id: _, ...row }) => row;

const prompt = { type: "prompt", message_id: "m", text: "Go." };
const use = (id, tool_name, input) => ({ type: "tool_use", tool_use_id: id, tool_name, input });
const bash = (id, command) => use(id, "Bash", { command });
const result = (id, is_error = false, text = "", images) => ({
  type: "tool_result",
  tool_use_id: id,
  result: { text, is_error },
  ...(images ? { images } : {}),
});
const delta = (text) => ({ type: "text_delta", text });

test("history and stream build the same rows", () => {
  const streamed = built(
    fixture("stream.jsonl")
      .filter((line) => line.method === "session/update" && line.params.session_id === "pinned")
      .map((line) => line.params),
  );
  const loaded = transcriptOf(fixture("get.jsonl")[0].result);
  assert.deepEqual(streamed.rows, loaded.rows);
  assert.deepEqual(streamed.queued, loaded.queued);
  assert.deepEqual(kinds(loaded.rows), [
    "input",
    "reasoning",
    "reply",
    "input",
    "tool",
    "reply",
    "input",
    "reply",
    "input",
    "reply",
  ]);
  assert.deepEqual(tools(loaded.rows), ["done"]);
  assert.deepEqual(toolImages(loaded.rows), [["image1"]]);

  const withImages = [
    { type: "prompt", message_id: "a", text: "Look.", images: ["i1"] },
    { type: "prompt", message_id: "b", text: "", images: ["i2", "i3"] },
    use("t", "Read", { file_path: "red.png" }),
    result("t", false, "", ["i4"]),
  ];
  const imagesLoaded = transcriptOf({ history: withImages, queued: [], approvals: [] });
  assert.deepEqual(built(withImages).rows, imagesLoaded.rows);
  assert.deepEqual(kinds(imagesLoaded.rows), ["input", "inputImages", "inputImages", "tool"]);
  assert.deepEqual(toolImages(imagesLoaded.rows), [["i4"]]);
});

test("missing or non-object tool inputs still show the call", () => {
  for (const input of [undefined, null, 17, [], "text"]) {
    const t = built([use("tool", "Example", input), result("tool")]);
    assert.deepEqual(t.rows[0].tool.input, {});
    assert.equal(t.rows[0].tool.outcome, "done");
  }
});

test("a tool ID can name an inherited object property", () => {
  for (const id of ["__proto__", "constructor", "toString"]) {
    const t = built([use(id, "Example", {}), result(id)]);
    assert.equal(t.rows[0].tool.outcome, "done");
  }
});

test("only user prompts change the last user prompt ID, even for image-only input", () => {
  const t = built([
    { type: "prompt", message_id: "image", images: ["i"] },
    { type: "prompt", message_id: "message", text: "hi", from: "s", from_label: "Other" },
  ]);
  assert.equal(t.lastUserPrompt, "image");
});

test("a tool result settles its tool", () => {
  const transcript = built([
    prompt,
    bash("a", "ls"),
    use("b", "Read", { file_path: "x" }),
    result("b", true),
    result("a", false, "", ["i"]),
  ]);
  assert.deepEqual(tools(transcript.rows), ["done", "failed"]);
  assert.deepEqual(toolImages(transcript.rows), [["i"], []]);
});

test("shell calls keep their command and output", () => {
  const transcript = built([
    prompt,
    use("a", "Bash", { command: "ls", description: "List files" }),
    use("b", "Read", { file_path: "x" }),
    result("a", false, "README.md"),
    result("b", false, "contents"),
  ]);
  const shells = transcript.rows.filter((row) => row.kind === "tool" && row.tool.shell).map((row) => row.tool.shell);
  assert.deepEqual(shells, [{ command: "ls", output: "README.md" }]);
});

test("only a send that runs or succeeds shows as a message", () => {
  const send = (id) => use(id, "mcp__ox__send_message", { to: "s2", text: "hi" });
  const transcript = built([prompt, send("ok"), result("ok"), send("bad"), result("bad", true), send("running")]);
  const sent = transcript.rows.filter((row) => row.kind === "tool").map((row) => sentMessage(row.tool, ox));
  assert.deepEqual(sent, [{ to: "s2", text: "hi" }, undefined, { to: "s2", text: "hi" }]);
  const stopped = built([prompt, send("a"), { type: "parked" }]);
  assert.equal(sentMessage(stopped.rows[1].tool, ox), undefined);
});

test("only a running tool with a waiting approval waits", () => {
  const status = (outcome, awaiting) =>
    toolStatus({ id: "t", tool: "Bash", input: {}, outcome, images: [] }, new Set(awaiting));
  assert.equal(status("running", ["t"]), "waiting");
  assert.equal(status("running", ["other"]), "running");
  assert.equal(status("running", []), "running");
  assert.equal(status("done", ["t"]), "done");
  assert.equal(status("failed", ["t"]), "failed");
  assert.equal(status("stopped", ["t"]), "stopped");
});

for (const end of [
  { type: "result", result: { text: "ok", is_error: false } },
  { type: "parked" },
  { type: "exited", error: "killed" },
]) {
  test(`${end.type} stops running tools`, () => {
    const transcript = built([prompt, bash("a", "ls"), result("a"), bash("b", "sleep"), end]);
    assert.deepEqual(tools(transcript.rows), ["done", "stopped"]);
  });
}

test("errors add rows", () => {
  const transcript = built([
    prompt,
    delta("Working"),
    { type: "result", result: { text: "Interrupted", is_error: true } },
    { type: "result", result: { text: "not shown", is_error: false } },
    { type: "exited", error: "claude exited: signal 9" },
  ]);
  assert.deepEqual(transcript.rows.map(shape), [
    { kind: "input", text: "Go." },
    { kind: "reply", text: "Working" },
    { kind: "error", text: "Interrupted" },
    { kind: "error", text: "claude exited: signal 9" },
  ]);
});

test("the queue follows prompts", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ message_id: id, text: id.toUpperCase() }));
  const transcript = transcriptOf({ history: [], queued: [a], approvals: [] });
  apply(transcript, { type: "prompt_queued", ...b });
  apply(transcript, { type: "prompt_queued", ...c });
  assert.deepEqual(
    transcript.queued.map((p) => p.message_id),
    ["a", "b", "c"],
  );
  apply(transcript, { type: "prompt", ...a });
  apply(transcript, { type: "prompt_cancelled", message_id: "c" });
  assert.deepEqual(
    transcript.queued.map((p) => p.message_id),
    ["b"],
  );
});

test("messages and reports are received rows", () => {
  const transcript = built([
    { type: "prompt", message_id: "m", text: "Hello.", from: "p", from_label: "Planner" },
    {
      type: "prompt",
      message_id: "r",
      reports: [
        { from: "c", from_label: "Child", text: "Done.\n\n# Notes\n" },
        { from: "o", from_label: "Other", text: "Failed." },
      ],
    },
    { type: "prompt", message_id: "a", text: "See.", images: ["i1", "i2"] },
    { type: "prompt", message_id: "b", text: " \n", images: ["i3"] },
  ]);
  assert.deepEqual(transcript.rows.map(shape), [
    { kind: "received", from: "Planner", text: "Hello." },
    { kind: "received", from: "Child", text: "Done.\n\n# Notes\n" },
    { kind: "received", from: "Other", text: "Failed." },
    { kind: "input", text: "See." },
    { kind: "inputImages", images: ["i1", "i2"], first: false },
    { kind: "inputImages", images: ["i3"], first: true },
  ]);
});

test("a reply closes into chunks as it streams", () => {
  const transcript = built([prompt, delta("One.\n\nTw")]);
  assert.deepEqual(transcript.rows.slice(1).map(shape), [{ kind: "replyTail", text: "One.\n\nTw" }]);
  apply(transcript, delta("o.\n"));
  assert.deepEqual(transcript.rows.slice(1).map(shape), [
    { kind: "reply", text: "One.\n\n" },
    { kind: "replyTail", text: "Two.\n" },
  ]);
  apply(transcript, { type: "reasoning_delta", text: "Next" });
  apply(transcript, { type: "reasoning_delta", text: " step" });
  assert.deepEqual(transcript.rows.slice(1).map(shape), [
    { kind: "reply", text: "One.\n\n" },
    { kind: "reply", text: "Two.\n" },
    { kind: "reasoning", text: "Next step" },
  ]);
  const ids = transcript.rows.map((row) => row.id);
  assert.equal(new Set(ids).size, 4);
});

test("a turn keeps every row in order", () => {
  const transcript = built([
    prompt,
    delta("Let me look."),
    bash("a", "ls"),
    result("a"),
    delta(" \n"),
    delta("Now I will fix it."),
    { type: "reasoning_delta", text: "Think." },
    bash("b", "make"),
    delta("Fixed."),
    { type: "result", result: { text: "Fixed.", is_error: false } },
  ]);
  assert.deepEqual(kinds(transcript.rows), ["input", "reply", "tool", "reply", "reasoning", "tool", "reply"]);
  assert.deepEqual(tools(transcript.rows), ["done", "stopped"]);
  const ids = transcript.rows.map((row) => row.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("a tool result after a mid-turn prompt settles its tool", () => {
  const next = { type: "prompt", message_id: "n", text: "Also." };
  assert.deepEqual(tools(built([prompt, bash("a", "ls"), next, result("a")]).rows), ["done"]);
  const ended = built([prompt, bash("a", "ls"), next, { type: "result", result: { text: "ok", is_error: false } }]);
  assert.deepEqual(tools(ended.rows), ["stopped"]);
});

test("approvals append, deduplicate, and end", () => {
  const ask = (id) => ({ type: "approval", request_id: id, request: { tool_name: "Bash", input: { command: id } } });
  const transcript = built([ask("a"), ask("b"), ask("a")]);
  assert.deepEqual(
    transcript.approvals.map((a) => a.id),
    ["a", "b"],
  );
  apply(transcript, { type: "approval_answered", request_id: "a" });
  assert.deepEqual(
    transcript.approvals.map((a) => a.id),
    ["b"],
  );
  apply(transcript, { type: "approval_cancelled", request_id: "b" });
  apply(transcript, { type: "approval_cancelled", request_id: "b" });
  assert.deepEqual(transcript.approvals, []);
});

test("snapshot approvals win over replayed history", () => {
  const kept = { request_id: "kept", request: { tool_name: "Bash", input: {} } };
  const transcript = transcriptOf({
    history: [{ type: "approval", request_id: "gone", request: { tool_name: "Bash", input: {} } }],
    queued: [],
    approvals: [kept],
  });
  assert.deepEqual(transcript.approvals, [{ id: "kept", request: kept.request }]);
});

test("the latest usage and context win", () => {
  const first = [{ interval_seconds: 18000, used_percent: 1, resets_at: "2026-01-01T00:00:00Z" }];
  const second = [{ interval_seconds: 18000, used_percent: 2, resets_at: "2026-01-01T00:00:00Z" }];
  assert.equal(transcriptOf().usage, undefined);
  assert.deepEqual(
    built([{ type: "usage", usage: first }, delta("hi"), { type: "usage", usage: second }]).usage,
    second,
  );
  const context = { tokens: 1000, window: 200000 };
  assert.deepEqual(built([{ type: "context", context }]).context, context);
  assert.equal(built([{ type: "context", context }, { type: "context" }]).context, undefined);
});

for (const [text, first, rest] of [
  ["Plan the change.", "Plan the change.", ""],
  ["\n  **Planning**  \n\nRead the file.\nThen edit it.\n", "**Planning**", "Read the file.\nThen edit it."],
  [" \n", "", ""],
]) {
  test(`an excerpt splits ${JSON.stringify(text)} at its first line`, () => {
    assert.deepEqual(excerpt(text), { first, rest });
  });
}

test("streamed text grows the existing row, leaving earlier row values in place", () => {
  const t = built([prompt, bash("a", "ls"), delta("Some text")]);
  const before = [...t.rows];
  apply(t, delta(" more"));
  assert.deepEqual(
    t.rows.map((r) => r.id),
    before.map((r) => r.id),
  );
  assert.equal(t.rows[0], before[0]);
  assert.equal(t.rows[1], before[1]);
  assert.equal(t.rows[2], before[2]);
  assert.equal(t.rows[2].text, "Some text more");
  apply(t, result("a"));
  assert.equal(t.rows[1].tool.outcome, "done");
  assert.deepEqual(t.taken, { m: true });
});

test("gaps follow the rows they separate", () => {
  const rows = built([
    { type: "prompt", message_id: "a", text: "See.", images: ["i1"] },
    delta("One.\n\nTwo.\n"),
    bash("a", "ls"),
    use("b", "Read", { file_path: "x" }),
    use("c", "mcp__ox__send_message", { to: "s", text: "hi" }),
    delta(" \n"),
  ]).rows;
  const gaps = rows.map((row, i) => gapAbove(row, rows[i - 1], ox));
  assert.deepEqual(gaps, ["none", "images", "item", "chunk", "item", "tool", "item", "none"]);
});

test("a send_message call's detail is its message, and a shell call's its command", () => {
  const rows = built([use("a", "send_message", { to: "abc", text: "\n  \nhello\nworld" }), bash("b", "ls")]).rows;
  assert.deepEqual(toolDetail(rows[0].tool, ox), {
    kind: "message",
    message: { to: "abc", text: "\n  \nhello\nworld" },
  });
  assert.deepEqual(toolDetail(rows[1].tool, ox), { kind: "shell", shell: { command: "ls" } });
});
