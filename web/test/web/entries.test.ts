import { expect, test } from "bun:test";
import {
  applyChange,
  type Entry,
  type ToolEntry,
  type TranscriptChange,
} from "../../src/web/entries";

const tool = (change: Partial<ToolEntry> = {}): ToolEntry => ({
  id: 0,
  kind: "tool",
  work: 1,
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

test("a transcript read from its middle keeps up, but for entries before it", () => {
  const user = { kind: "user", text: "hi", images: [] } as const;
  const before = apply({ type: "set", entry: { id: 7, ...user } });
  const after = [
    { type: "set", entry: { id: 8, kind: "agent", text: "Hel" } },
    { type: "append", id: 8, text: "lo" },
  ] satisfies TranscriptChange[];
  expect(after.reduce<readonly Entry[]>(applyChange, before)).toEqual([
    { id: 7, ...user },
    { id: 8, kind: "agent", text: "Hello" },
  ]);
  const earlier = tool({ id: 6, status: "completed" });
  expect(applyChange(before, { type: "set", entry: earlier })).toBe(before);
  expect(applyChange(before, { type: "append", id: 6, text: "x" })).toBe(
    before,
  );
});
