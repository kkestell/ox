import { expect, test } from "bun:test";
import {
  applyChange,
  callKeys,
  type Entry,
  type ToolEntry,
  type TranscriptChange,
} from "../../src/web/entries";

const tool = (change: Partial<ToolEntry> = {}): ToolEntry => ({
  id: 0,
  kind: "tool",
  call: "a",
  name: "shell",
  status: "running",
  input: null,
  result: null,
  ...change,
});

function apply(...changes: TranscriptChange[]) {
  return changes.reduce<readonly Entry[]>(applyChange, []);
}

test("adds entries in order and appends streamed text to one", () => {
  const entries = apply(
    { type: "set", entry: { id: 0, kind: "user", text: "hi", images: [] } },
    { type: "set", entry: { id: 1, kind: "agent", text: "Hel" } },
    { type: "append", id: 1, text: "lo" },
  );
  expect(entries).toEqual([
    { id: 0, kind: "user", text: "hi", images: [] },
    { id: 1, kind: "agent", text: "Hello" },
  ]);
});

test("replaces a tool call's entry in place", () => {
  const done = tool({ status: "failed", result: "1 failing" });
  const entries = apply(
    { type: "set", entry: tool() },
    { type: "set", entry: { id: 1, kind: "agent", text: "Running" } },
    { type: "set", entry: done },
  );
  expect(entries[0]).toBe(done);
});

test("returns a new array for a change and the same array for none", () => {
  const before = apply({
    type: "set",
    entry: { id: 0, kind: "agent", text: "a" },
  });
  const after = applyChange(before, { type: "append", id: 0, text: "b" });
  expect(after).not.toBe(before);
  expect(before[0]).toEqual({ id: 0, kind: "agent", text: "a" });

  expect(applyChange(before, { type: "append", id: 9, text: "x" })).toBe(
    before,
  );
  const tools = apply({ type: "set", entry: tool() });
  expect(applyChange(tools, { type: "append", id: 0, text: "x" })).toBe(tools);

  // A change that changes nothing keeps the identity too.
  expect(applyChange(before, { type: "append", id: 0, text: "" })).toBe(before);
});

test("a call's key has its turn, as agents can use an ID again in another", () => {
  const ended = { kind: "notice", text: "Interrupted", ends: true } as const;
  const entries: Entry[] = [
    tool({ id: 0 }),
    { id: 1, kind: "end" },
    { id: 2, kind: "notice", text: "Ur restarted" },
    tool({ id: 3 }),
    { id: 4, ...ended },
    tool({ id: 5 }),
  ];
  expect([...callKeys(entries)]).toEqual([
    [0, "1:a"],
    [3, "2:a"],
    [5, "3:a"],
  ]);
});
