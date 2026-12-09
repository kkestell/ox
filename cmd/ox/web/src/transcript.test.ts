import { expect, it } from "vitest";
import type { Update } from "./protocol.ts";
import { emptyTranscript, project } from "./transcript.ts";

const delta = (text: string, message_id?: string): Update => ({ type: "text_delta", text, message_id });
const reasoning = (text: string, message_id?: string): Update => ({ type: "reasoning_delta", text, message_id });
it("projects compact history and fragmented batches into the same rows and continuing tail", () => {
  const input: Update[] = [
    { type: "prompt", text: " A prompt\nwith lines" },
    delta("a b", "one"),
    reasoning("First thought\ncontinued", "one"),
    reasoning("Different ID", "two"),
    reasoning("Same absent ID"),
    { type: "usage" },
    reasoning("After usage"),
    { type: "context" },
    reasoning("After context"),
    delta("c", "one"),
    { type: "tool_use", tool_use_id: "call", tool_name: "Read", input: { file_path: "notes.md" } },
    delta("d", "one"),
    { type: "tool_result", tool_use_id: "call", result: { text: "notes", is_error: false } },
    delta("e"),
    delta("f", "two"),
    { type: "result" },
    { type: "prompt", text: "foreign\nfull", from: "parent", from_label: "Parent" },
    delta(" \n"),
    {
      type: "prompt",
      reports: [
        { from: "child-a", from_label: "Child A", from_name: "a", text: "one\ncontinued" },
        { from: "child-b", from_label: "Child B", from_name: "b", text: "two" },
      ],
    },
    delta("g"),
    { type: "prompt" },
    delta("autonomous"),
    reasoning(" \n", "blank"),
    reasoning("Tail thought"),
  ];
  const replyTail = project(emptyTranscript, input.slice(0, -2));
  expect(replyTail.tail).toMatchObject({ key: 16, kind: "reply", text: "autonomous" });
  const finishedReply = project(replyTail, [delta(" reply"), { type: "result" }]);
  expect(finishedReply.rows.slice(16)).toEqual([{ key: 16, kind: "reply", text: "autonomous reply" }]);
  expect(finishedReply.tail).toBeUndefined();
  const history = project(emptyTranscript, input);
  const live = [
    input[0],
    delta("a", "one"),
    { type: "usage" } as const,
    delta(" b", "one"),
    reasoning("First thought", "one"),
    { type: "state", state: "running" } as const,
    reasoning("\ncontinued", "one"),
    input[3],
    reasoning("Same"),
    reasoning(" absent ID"),
    ...input.slice(5),
  ].reduce((current, update) => project(current, [update]), emptyTranscript);
  expect(live).toEqual(history);
  expect(history.rows.map((row) => [row.key, row.kind, row.kind === "tool" ? row.input.name : row.text])).toEqual([
    [0, "prompt", " A prompt\nwith lines"],
    [1, "reply", "a b"],
    [2, "reasoning", "First thought\ncontinued"],
    [3, "reasoning", "Different ID"],
    [4, "reasoning", "Same absent ID"],
    [5, "reasoning", "After usage"],
    [6, "reasoning", "After context"],
    [7, "reply", "c"],
    [8, "tool", "Read"],
    [9, "reply", "d"],
    [10, "reply", "e"],
    [11, "reply", "f"],
    [12, "received", "foreign\nfull"],
    [13, "received", "one\ncontinued"],
    [14, "received", "two"],
    [15, "reply", "g"],
    [16, "reply", "autonomous"],
  ]);
  expect(history.rows[8]).toMatchObject({ call: { kind: "done" } });
  expect(history.tail).toMatchObject({ key: 17, kind: "reasoning", text: "Tail thought" });
  expect(history.rows.slice(12, 15)).toEqual([
    { key: 12, kind: "received", from: "parent", from_label: "Parent", text: "foreign\nfull" },
    { key: 13, kind: "received", from: "child-a", from_label: "Child A", from_name: "a", text: "one\ncontinued" },
    { key: 14, kind: "received", from: "child-b", from_label: "Child B", from_name: "b", text: "two" },
  ]);
  expect(project(emptyTranscript, input, history.rows).rows.every((row, i) => row === history.rows[i])).toBe(true);
  const changed = input.map(
    (update): Update =>
      update.type !== "prompt"
        ? update
        : update.reports
          ? {
              ...update,
              reports: update.reports.map((report) =>
                report.from === "child-a" ? { ...report, from_name: "new" } : { ...report, text: "two changed" },
              ),
            }
          : update.from
            ? { ...update, from: "another-parent" }
            : update,
  );
  const refreshed = project(emptyTranscript, changed, history.rows);
  expect(refreshed.rows[12]).not.toBe(history.rows[12]);
  expect(refreshed.rows[13]).not.toBe(history.rows[13]);
  expect(refreshed.rows[14]).not.toBe(history.rows[14]);
  const growing = project(history, [reasoning(" continues")]);
  expect(growing.rows).toBe(history.rows);
  const completed = project(growing, [delta(" reply"), { type: "result" }]);
  expect(completed.rows.slice(17)).toEqual([
    { key: 17, kind: "reasoning", text: "Tail thought continues" },
    { key: 18, kind: "reply", text: " reply" },
  ]);
  expect(completed.tail).toBeUndefined();
});

it.each(["result", "exited", "parked"] as const)("settles unfinished calls only on %s", (boundary) => {
  const use = (id: string, tool_name = "Bash"): Update => ({
    type: "tool_use",
    tool_use_id: id,
    tool_name,
    input: { command: "echo hi\n" },
  });
  const approval = (request_id: string, tool_use_id: string): Update => ({
    type: "approval",
    request_id,
    request: { tool_use_id },
  });
  const result = (id: string, is_error: boolean): Update => ({
    type: "tool_result",
    tool_use_id: id,
    result: { text: "  <text>\n next\n", is_error },
  });
  const history: Update[] = [
    use("a"),
    use("b", "shell"),
    use("c", "Read"),
    { type: "prompt", text: "Continue" },
    delta("text", "new"),
  ];
  const initial = project(emptyTranscript, history);
  const waiting = project(initial, [approval("r1", "a"), approval("r2", "a"), approval("r3", "b")]);
  expect(waiting).toEqual(
    project(emptyTranscript, [...history, approval("r1", "a"), approval("r2", "a"), approval("r3", "b")]),
  );
  expect(waiting.rows[0]).toMatchObject({ call: { kind: "active", approvals: ["r1", "r2"] } });
  expect(waiting.rows[1]).toMatchObject({ call: { kind: "active", approvals: ["r3"] } });
  expect(waiting.rows[2]).toBe(initial.rows[2]);
  expect(waiting.tail).toBe(initial.tail);
  const unrelated = project(waiting, [
    approval("r4", "missing"),
    { type: "approval", request_id: "r5", request: null },
    { type: "approval_cancelled", request_id: "missing" },
  ]);
  expect(unrelated).toBe(waiting);
  const grown = project(unrelated, [delta(" continues", "new")]);
  expect(grown.rows).toBe(waiting.rows);
  expect(grown.tail?.text).toBe("text continues");
  const answered = project(grown, [{ type: "approval_answered", request_id: "r1" }]);
  expect(answered.rows[0]).toMatchObject({ call: { kind: "active", approvals: ["r2"] } });
  expect(answered.rows[1]).toBe(waiting.rows[1]);
  const cancelled = project(answered, [{ type: "approval_cancelled", request_id: "r2" }]);
  expect(cancelled.rows[0]).toMatchObject({ call: { kind: "active", approvals: [] } });
  const outcomes = project(cancelled, [result("b", true), result("a", false)]);
  expect(outcomes.rows[0]).toMatchObject({ call: { kind: "done", output: "  <text>\n next\n" } });
  expect(outcomes.rows[1]).toMatchObject({ call: { kind: "failed", output: "  <text>\n next\n" } });
  expect(outcomes.rows[2]).toBe(initial.rows[2]);
  const stopped = project(outcomes, [{ type: boundary }]);
  expect(stopped.rows[2]).toMatchObject({ call: { kind: "stopped" } });
  expect(stopped.rows[0]).toBe(outcomes.rows[0]);
  expect(stopped.rows[1]).toBe(outcomes.rows[1]);
  expect(stopped.unfinished.size).toBe(0);
  expect(stopped.rows).toHaveLength(5);
  expect(project(stopped, [result("c", true), { type: "approval_answered", request_id: "r3" }])).toBe(stopped);
  const replay = [...history, delta(" continues", "new"), result("b", true), result("a", false), { type: boundary }];
  expect(project(emptyTranscript, replay, stopped.rows).rows.every((row, i) => row === stopped.rows[i])).toBe(true);
});

it("refreshes a send when only the continuation changes", () => {
  const updates = (text: string): Update[] => [
    { type: "tool_use", tool_use_id: "send", tool_name: "send_message", input: { to: "someone", text } },
    { type: "tool_result", tool_use_id: "send", result: { text: "accepted", is_error: false } },
  ];
  const first = project(emptyTranscript, updates("same\nold"));
  expect(project(emptyTranscript, updates("same\nold"), first.rows).rows[0]).toBe(first.rows[0]);
  const next = project(emptyTranscript, updates("same\nnew"), first.rows);
  expect(next.rows[0]).not.toBe(first.rows[0]);
  expect(next.rows[0]).toMatchObject({ input: { message: { text: "same\nnew" } } });
});
