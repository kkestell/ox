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
    { type: "tool_use" },
    delta("d", "one"),
    { type: "tool_result" },
    delta("e"),
    delta("f", "two"),
    { type: "result" },
    { type: "prompt", text: "foreign", from: "parent" },
    delta(" \n"),
    { type: "prompt", reports: [], text: "report" },
    delta("g"),
    { type: "prompt" },
    delta("autonomous"),
    reasoning(" \n", "blank"),
    reasoning("Tail thought"),
  ];
  const replyTail = project(emptyTranscript, input.slice(0, -2));
  expect(replyTail.tail).toMatchObject({ key: 12, kind: "reply", text: "autonomous" });
  const finishedReply = project(replyTail, [delta(" reply"), { type: "result" }]);
  expect(finishedReply.rows.slice(12)).toEqual([{ key: 12, kind: "reply", text: "autonomous reply" }]);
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
  expect(history.rows.map(({ key, kind, text }) => [key, kind, text])).toEqual([
    [0, "prompt", " A prompt\nwith lines"],
    [1, "reply", "a b"],
    [2, "reasoning", "First thought\ncontinued"],
    [3, "reasoning", "Different ID"],
    [4, "reasoning", "Same absent ID"],
    [5, "reasoning", "After usage"],
    [6, "reasoning", "After context"],
    [7, "reply", "c"],
    [8, "reply", "d"],
    [9, "reply", "e"],
    [10, "reply", "f"],
    [11, "reply", "g"],
    [12, "reply", "autonomous"],
  ]);
  expect(history.tail).toMatchObject({ key: 13, kind: "reasoning", text: "Tail thought" });
  const growing = project(history, [reasoning(" continues")]);
  expect(growing.rows).toBe(history.rows);
  const completed = project(growing, [delta(" reply"), { type: "result" }]);
  expect(completed.rows.slice(13)).toEqual([
    { key: 13, kind: "reasoning", text: "Tail thought continues" },
    { key: 14, kind: "reply", text: " reply" },
  ]);
  expect(completed.tail).toBeUndefined();
});
