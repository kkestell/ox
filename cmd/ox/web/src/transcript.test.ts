import { expect, it } from "vitest";
import type { Update } from "./protocol.ts";
import { emptyTranscript, project, workingSince } from "./transcript.ts";

const success: Update = { type: "result", result: { text: "Complete reply", is_error: false } };
const delta = (text: string, message_id?: string): Update => ({ type: "text_delta", text, message_id });
const reasoning = (text: string, message_id?: string): Update => ({ type: "reasoning_delta", text, message_id });
const running = { state: "running", turn_started_at: "2026-12-09T01:02:03Z" } as const;

it("keeps queued, dropped, and taken shell completions distinct from prompts", () => {
  const shell_completion = { process_id: "p", command: "make", exit_code: 1, output: "<failed>" };
  const note = { message_id: "notice", shell_completion };
  const state = project(emptyTranscript, [
    { type: "prompt_queued", message_id: "user", text: "correction" },
    { type: "prompt_queued", ...note },
  ]);
  expect(state.queued.get("notice")).toMatchObject([{ kind: "completion", completion: shell_completion }]);
  for (const type of ["prompt_cancelled", "prompt"] as const) {
    const next = project(state, [{ type, ...note }]);
    expect([...next.queued.keys()]).toEqual(["user"]);
    expect(next.rows).toEqual(type === "prompt" ? state.queued.get("notice") : []);
  }
});

it("shows turn time only while running without an unfinished call", () => {
  for (const updates of [[], [delta("streaming")], [delta("reply"), success]]) {
    expect(workingSince(project(emptyTranscript, updates), running)).toBe(running.turn_started_at);
  }
  for (const state of ["idle", "background", "parked", "requires_action"] as const)
    expect(workingSince(emptyTranscript, { ...running, state })).toBeUndefined();
});

it("projects compact history and fragmented batches into the same rows and continuing tail", () => {
  const input: Update[] = [
    { type: "prompt", message_id: "p1", images: ["a", "b"], text: " A prompt\nwith lines" },
    delta("a b", "one"),
    reasoning("First thought\ncontinued", "one"),
    reasoning("Different ID", "two"),
    reasoning("Same absent ID"),
    { type: "usage", usage: [] },
    reasoning("After usage"),
    { type: "context" },
    reasoning("After context"),
    delta("c", "one"),
    { type: "tool_use", tool_use_id: "call", tool_name: "Read", input: { file_path: "notes.md" } },
    delta("d", "one"),
    { type: "tool_result", tool_use_id: "call", result: { text: "notes", is_error: false }, images: ["x"] },
    delta("e"),
    delta("f", "two"),
    success,
    { type: "prompt", message_id: "p2", text: "foreign\nfull", from: "parent", from_label: "Parent" },
    delta(" \n"),
    {
      type: "prompt",
      message_id: "p3",
      reports: [
        { from: "child-a", from_label: "Child A", from_name: "a", text: "one\ncontinued" },
        { from: "child-b", from_label: "Child B", from_name: "b", text: "two" },
      ],
    },
    delta("g"),
    { type: "prompt", message_id: "p4" },
    delta("autonomous"),
    reasoning(" \n", "blank"),
    reasoning("Tail thought"),
  ];
  const replyTail = project(emptyTranscript, input.slice(0, -2));
  expect(replyTail.tail).toMatchObject({ key: 16, kind: "reply", text: "autonomous" });
  const finishedReply = project(replyTail, [delta(" reply"), success]);
  expect(finishedReply.rows.slice(16)).toEqual([{ key: 16, kind: "reply", text: "autonomous reply" }]);
  expect(finishedReply.tail).toBeUndefined();
  const history = project(emptyTranscript, input);
  const live = [
    input[0],
    delta("a", "one"),
    { type: "prompt_queued", message_id: "drop-a", text: "same" } as const,
    { type: "prompt_queued", message_id: "drop-b", text: "same" } as const,
    { type: "prompt_cancelled", message_id: "drop-b", text: "same" } as const,
    { type: "usage", usage: [] } as const,
    delta(" b", "one"),
    reasoning("First thought", "one"),
    { type: "prompt_cancelled", message_id: "drop-a", text: "same" } as const,
    { type: "prompt_queued", message_id: "p2", text: "foreign\nfull", from: "parent", from_label: "Parent" } as const,
    { type: "state", state: "running" } as const,
    reasoning("\ncontinued", "one"),
    input[3],
    reasoning("Same"),
    reasoning(" absent ID"),
    ...input.slice(5),
  ].reduce((current, update) => project(current, [update]), emptyTranscript);
  expect(live).toEqual(history);
  expect(
    history.rows.map((row) => [
      row.key,
      row.kind,
      row.kind === "tool" ? row.input.name : row.kind === "completion" ? row.completion.output : row.text,
    ]),
  ).toEqual([
    ["input:p1:0", "prompt", " A prompt\nwith lines"],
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
    ["input:p2:0", "received", "foreign\nfull"],
    ["input:p3:0", "received", "one\ncontinued"],
    ["input:p3:1", "received", "two"],
    [15, "reply", "g"],
    [16, "reply", "autonomous"],
  ]);
  expect(history.rows[8]).toMatchObject({ call: { kind: "done", output: "notes", images: ["x"] } });
  expect(history.tail).toMatchObject({ key: 17, kind: "reasoning", text: "Tail thought" });
  expect(history.rows.slice(12, 15)).toEqual([
    { key: "input:p2:0", kind: "received", from: "parent", from_label: "Parent", text: "foreign\nfull" },
    {
      key: "input:p3:0",
      kind: "received",
      from: "child-a",
      from_label: "Child A",
      from_name: "a",
      text: "one\ncontinued",
    },
    { key: "input:p3:1", kind: "received", from: "child-b", from_label: "Child B", from_name: "b", text: "two" },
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
            : update.from === undefined &&
                update.reports === undefined &&
                !update.shell_completion &&
                update.message_id === "p1"
              ? { ...update, images: ["b", "a"] }
              : update,
  );
  const refreshed = project(
    emptyTranscript,
    changed.map((u) =>
      u.type === "tool_result" ? { ...u, images: ["y"], result: { ...u.result, text: "updated notes" } } : u,
    ),
    history.rows,
  );
  expect(refreshed.rows[8]).toMatchObject({ call: { output: "updated notes", images: ["y"] } });
  const changedOutput = project(
    emptyTranscript,
    input.map((u) => (u.type === "tool_result" ? { ...u, result: { ...u.result, text: "only output changed" } } : u)),
    history.rows,
  );
  expect(changedOutput.rows[8]).not.toBe(history.rows[8]);
  expect(changedOutput.rows[8]).toMatchObject({ call: { output: "only output changed" } });
  expect(refreshed.rows[0]).not.toBe(history.rows[0]);
  expect(refreshed.rows[0]).toMatchObject({ images: ["b", "a"] });
  expect(refreshed.rows[12]).not.toBe(history.rows[12]);
  expect(refreshed.rows[13]).not.toBe(history.rows[13]);
  expect(refreshed.rows[14]).not.toBe(history.rows[14]);
  const growing = project(history, [reasoning(" continues")]);
  expect(growing.rows).toBe(history.rows);
  const completed = project(growing, [delta(" reply"), success]);
  expect(completed.rows.slice(17)).toEqual([
    { key: 17, kind: "reasoning", text: "Tail thought continues" },
    { key: 18, kind: "reply", text: " reply" },
  ]);
  expect(completed.tail).toBeUndefined();
});

it.each<{ boundary: Update; error?: string }>([
  { boundary: success },
  {
    boundary: { type: "result", result: { text: "Interrupted", is_error: true, interrupted: true } },
    error: "Interrupted",
  },
  { boundary: { type: "result", result: { text: "<literal>\nreason", is_error: true } }, error: "<literal>\nreason" },
  { boundary: { type: "result", result: { text: "", is_error: true } }, error: "Turn failed" },
  { boundary: { type: "exited", error: "Process exited" }, error: "Process exited" },
  { boundary: { type: "exited" } },
  { boundary: { type: "parked" } },
])("settles unfinished calls at $boundary.type ($error)", ({ boundary, error }) => {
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
    { type: "prompt", message_id: "continue", text: "Continue" },
    delta("text", "new"),
  ];
  const initial = project(emptyTranscript, history);
  const waiting = project(initial, [approval("r1", "a"), approval("r2", "a"), approval("r3", "b")]);
  expect(waiting).toEqual(
    project(emptyTranscript, [...history, approval("r1", "a"), approval("r2", "a"), approval("r3", "b")]),
  );
  expect(waiting.rows[0]).toMatchObject({ call: { kind: "active", tool_use_id: "a" } });
  expect(waiting.rows[1]).toMatchObject({ call: { kind: "active", tool_use_id: "b" } });
  expect(waiting.rows).toBe(initial.rows);
  expect([...waiting.approvals.keys()]).toEqual(["r1", "r2", "r3"]);
  expect(waiting.rows[2]).toBe(initial.rows[2]);
  expect(waiting.tail).toBe(initial.tail);
  const unrelated = project(waiting, [
    approval("r4", "missing"),
    { type: "approval", request_id: "r5", request: null },
    { type: "approval_cancelled", request_id: "missing" },
  ]);
  expect([...unrelated.approvals.keys()]).toEqual(["r1", "r2", "r3", "r4", "r5"]);
  expect(unrelated.rows).toBe(waiting.rows);
  expect(unrelated.tail).toBe(waiting.tail);
  expect(project(unrelated, [approval("r1", "a"), { type: "approval_cancelled", request_id: "absent" }])).toBe(
    unrelated,
  );
  const grown = project(unrelated, [delta(" continues", "new")]);
  expect(grown.rows).toBe(waiting.rows);
  expect(grown.tail?.text).toBe("text continues");
  const answered = project(grown, [{ type: "approval_answered", request_id: "r1" }]);
  expect(grown.approvals).toBe(unrelated.approvals);
  expect([...answered.approvals.keys()]).toEqual(["r2", "r3", "r4", "r5"]);
  expect(answered.rows).toBe(waiting.rows);
  const cancelled = project(answered, [{ type: "approval_cancelled", request_id: "r2" }]);
  expect([...cancelled.approvals.keys()]).toEqual(["r3", "r4", "r5"]);
  expect(cancelled.rows).toBe(waiting.rows);
  const outcomes = project(cancelled, [result("b", true), result("a", false)]);
  expect(outcomes.rows[0]).toMatchObject({ call: { kind: "done", output: "  <text>\n next\n" } });
  expect(outcomes.rows[1]).toMatchObject({ call: { kind: "failed", output: "  <text>\n next\n" } });
  expect(outcomes.rows[2]).toBe(initial.rows[2]);
  expect(workingSince(outcomes, running)).toBeUndefined();
  const resolved = project(outcomes, [result("c", false)]);
  expect(resolved.rows[2]).toMatchObject({ call: { kind: "done", output: "  <text>\n next\n" } });
  expect(workingSince(resolved, running)).toBe(running.turn_started_at);
  const partial = project(outcomes, [delta("Partial reply")]);
  const stopped = project(partial, [boundary]);
  expect(stopped.rows[2]).toMatchObject({ call: { kind: "stopped" } });
  expect(stopped.rows[0]).toBe(outcomes.rows[0]);
  expect(stopped.rows[1]).toBe(outcomes.rows[1]);
  expect(stopped.unfinished.size).toBe(0);
  expect(stopped.rows.slice(5)).toEqual([
    { key: 5, kind: "reply", text: "Partial reply" },
    ...(error ? [{ key: 6, kind: "error", text: error }] : []),
  ]);
  expect(stopped.approvals).toBe(cancelled.approvals);
  expect(project(stopped, [result("c", true)])).toBe(stopped);
  const remaining = project(stopped, [{ type: "approval_answered", request_id: "r3" }]);
  expect([...remaining.approvals.keys()]).toEqual(["r4", "r5"]);
  expect(remaining.rows).toBe(stopped.rows);
  const replay = [
    ...history,
    delta(" continues", "new"),
    result("b", true),
    result("a", false),
    delta("Partial reply"),
    boundary,
  ];
  expect(project(emptyTranscript, replay, stopped.rows).rows.every((row, i) => row === stopped.rows[i])).toBe(true);
});

it("keeps pending input separate from history until uptake", () => {
  const start = project(emptyTranscript, [{ type: "prompt", message_id: "start", text: "Start" }, delta("part")]);
  const photo = { message_id: "image", images: ["photo"] };
  const reports = {
    message_id: "reports",
    reports: [
      { from: "child", from_label: "Title", from_name: "worker", text: "one" },
      { from: "child", from_label: "Title", from_name: "worker", text: "two" },
    ],
  };
  const pending = project(start, [
    { type: "prompt_queued", ...photo },
    { type: "prompt_queued", message_id: "a", text: "same" },
    { type: "prompt_queued", message_id: "b", text: "same" },
    { type: "prompt_queued", ...reports },
  ]);
  expect(pending.rows).toBe(start.rows);
  expect(pending.tail).toBe(start.tail);
  expect([...pending.queued.keys()]).toEqual(["image", "a", "b", "reports"]);
  const refused = project(pending, [{ type: "prompt_cancelled", message_id: "b", error: "Not added" }]);
  expect([...refused.queued.keys()]).toEqual(["image", "a", "reports"]);
  expect(refused.rows.at(-1)).toMatchObject({ kind: "error", text: "Not added" });
  const cancelled = project(pending, [{ type: "prompt_cancelled", message_id: "b", text: "same" }]);
  expect(cancelled.rows).toBe(start.rows);
  expect(cancelled.tail).toBe(start.tail);
  expect([...cancelled.queued.keys()]).toEqual(["image", "a", "reports"]);
  expect(project(cancelled, [{ type: "prompt_cancelled", message_id: "b" }])).toBe(cancelled);
  const grown = project(cancelled, [delta("ial")]);
  expect(grown.queued).toBe(cancelled.queued);
  const stopped = project(grown, [
    { type: "result", result: { text: "Interrupted", is_error: true, interrupted: true } },
    { type: "exited" },
    { type: "parked" },
  ]);
  expect(stopped.queued).toBe(grown.queued);
  const taken = project(stopped, [{ type: "prompt", ...photo }, delta("next"), { type: "prompt", ...reports }]);
  expect([...taken.queued.keys()]).toEqual(["a"]);
  expect(taken.rows.slice(1)).toEqual([
    { key: 1, kind: "reply", text: "partial" },
    { key: 2, kind: "error", text: "Interrupted" },
    { key: "input:image:0", kind: "prompt", text: "", images: ["photo"] },
    { key: 4, kind: "reply", text: "next" },
    ...pending.queued.get("reports")!,
  ]);
  const changed = project(taken, [{ type: "prompt", message_id: "a", text: "Taken text" }]);
  expect(changed.rows.at(-1)).toMatchObject({ key: "input:a:0", text: "Taken text" });
  expect(changed.queued.size).toBe(0);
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
