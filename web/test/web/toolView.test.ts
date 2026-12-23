import { expect, test } from "bun:test";
import type { Output, ProcessInfo } from "../../src/shared/urd";
import type { ToolEntry } from "../../src/web/entries";
import {
  type Body,
  callView,
  diffOf,
  otherArguments,
  viewOf,
} from "../../src/web/toolView";

const code = (text: string, language: string, first: number | null): Body => ({
  kind: "code",
  text,
  language,
  first,
});

function show(name: string, input: object, output: Output | null = null) {
  return viewOf(name, input, output, "/work");
}

function call(name: string, fields: Partial<ToolEntry>): ToolEntry {
  const base = { id: 0, kind: "tool", call: "a", input: {} } as const;
  return { ...base, name, status: "completed", result: null, ...fields };
}

test("a path is relative only inside the session's directory", () => {
  const subject = (path: string) => show("read", { path }).subject;
  expect(subject("/work/src/a.ts")).toBe("src/a.ts");
  expect(subject("/workshop/a.ts")).toBe("/workshop/a.ts");
});

test("a read shows which lines it got, by their numbers", () => {
  const read = { type: "read", lines: ["a", "b"], cut: false } as const;
  const input = { path: "/work/a.ts" };
  const whole = show("read", input, { ...read, first: 1, next: null });
  expect(whole.detail).toBe("2 lines");
  const part = show("read", input, { ...read, first: 9, next: 11 });
  expect(part.detail).toBe("lines 9–10");
  expect(part.bodies).toEqual([code("a\nb", "ts", 9)]);
});

test("a diff keeps the lines alike at both ends and numbers the rest", () => {
  const lines = diffOf("a\nold\nz\n", "a\nnew\nmore\nz\n", 5);
  expect(lines).toEqual([
    { kind: "same", number: 5, text: "a" },
    { kind: "removed", number: 6, text: "old" },
    { kind: "added", number: 6, text: "new" },
    { kind: "added", number: 7, text: "more" },
    { kind: "same", number: 8, text: "z" },
  ]);
  // A line that is alike counts for one end only.
  expect(diffOf("a", "a\na", null).map(({ kind }) => kind)).toEqual([
    "same",
    "added",
  ]);
});

test("matches are grouped by file", () => {
  const a = { path: "/work/a", line: 1, text: "x" };
  const b = { path: "/work/b", line: 2, text: "x" };
  const matches = [a, { ...a, line: 3 }, b];
  const output = {
    type: "matches",
    matches,
    more: true,
    skipped: null,
  } as const;
  const view = show("grep", { pattern: "x", path: "/work/src" }, output);
  expect(view).toMatchObject({
    note: "in src",
    detail: "3+ matches in 2 files",
  });
  expect(view.bodies).toEqual([
    { kind: "matches", path: "a", matches: matches.slice(0, 2) },
    { kind: "matches", path: "b", matches: [b] },
  ]);
});

test("a command is named by its description, and only a bad exit is told", () => {
  const input = { command: "make", description: "Build" };
  const ran = (state: ProcessInfo["state"]) => {
    const process = { id: "p", ...input, started: 0, state };
    return show("shell", input, { type: "ran", process, printed: "done\n" });
  };
  const ended = (exit: { code: number }) =>
    ran({ ended: { at: 1, exit, stopped: false } });
  expect(ended({ code: 0 })).toMatchObject({ verb: "Build", detail: "" });
  expect(ended({ code: 2 }).detail).toBe("exit 2");
  expect(ran("background").detail).toBe("background");
  expect(ended({ code: 0 }).bodies).toEqual([
    code("make", "sh", null),
    { kind: "text", text: "done\n" },
  ]);
});

test("a call that did nothing shows what the agent was told", () => {
  const result = "No such file\nTry another";
  const failed = call("read", { status: "failed", result });
  const body = { kind: "text", text: result } as const;
  expect(callView(failed, null, "/work")).toMatchObject({
    detail: "No such file",
    bodies: [body],
  });
  const unknown = call("fetch", { input: null, result });
  expect(callView(unknown, null, "/work")).toMatchObject({
    verb: "fetch",
    bodies: [body],
  });
  // What only confirms the call is left out.
  const sent = call("notify_user", { result: "Marked" });
  expect(callView(sent, null, "/work").bodies).toEqual([]);
});

test("input that isn't what the tool takes still shows", () => {
  for (const input of [null, "x", [1], { path: 3, command: {} }]) {
    expect(viewOf("edit", input, null, "/work").verb).toBe("Edit");
    expect(viewOf("create_session", input, null, "/work").verb).toBe("Start");
  }
});

test("an approval names each argument its view leaves out", () => {
  const input = { command: "cat", description: "Echo", stdin: true };
  expect(otherArguments("shell", input)).toEqual([
    { name: "stdin", value: "true" },
  ]);
  const stop = { action: "stop", process_id: "p", command: "make" };
  const named = { ...stop, description: "Build" };
  expect(show("shell_process", named)).toMatchObject({
    verb: "Stop",
    subject: "Build",
  });
  expect(otherArguments("shell_process", named)).toEqual([
    { name: "process_id", value: "p" },
    { name: "command", value: "make" },
  ]);
});
