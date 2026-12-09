import { expect, it } from "vitest";
import type { Update } from "./protocol.ts";
import { emptyTranscript, project } from "./transcript.ts";

const delta = (text: string, message_id?: string): Update => ({ type: "text_delta", text, message_id });
it("projects compact history and fragmented batches into the same rows and continuing tail", () => {
  const input: Update[] = [
    { type: "prompt", text: " A prompt\nwith lines" },
    delta("a b", "one"),
    { type: "reasoning_delta" },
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
  ];
  const history = project(emptyTranscript, input);
  const live = [input[0], delta("a", "one"), { type: "usage" } as const, delta(" b", "one"), ...input.slice(2)].reduce(
    (current, update) => project(current, [update]),
    emptyTranscript,
  );
  expect(live).toEqual(history);
  expect(history.rows.map(({ key, kind, text }) => [key, kind, text])).toEqual([
    [0, "prompt", " A prompt\nwith lines"],
    [1, "reply", "a b"],
    [2, "reply", "c"],
    [3, "reply", "d"],
    [4, "reply", "e"],
    [5, "reply", "f"],
    [6, "reply", "g"],
  ]);
  expect(history.tail).toMatchObject({ key: 7, text: "autonomous" });
  const end = { type: "result", result: { text: "autonomous reply" } } as const;
  const completed = project(history, [delta(" reply"), end]);
  expect(completed.rows.slice(7)).toEqual([{ key: 7, kind: "reply", text: "autonomous reply" }]);
  expect(completed.tail).toBeUndefined();
});
