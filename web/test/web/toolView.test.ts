import { expect, test } from "bun:test";
import type { Output, ProcessInfo } from "../../src/shared/oxd";
import type { ToolEntry } from "../../src/web/entries";
import {
  type Body,
  callView,
  diffOf,
  jobView,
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
  const base = { id: 0, kind: "tool", work: 1, call: "a", input: {} } as const;
  return { ...base, name, status: "completed", result: null, ...fields };
}

test("a path is relative only inside the session's directory", () => {
  const subject = (path: string) => show("read", { path }).subject;
  expect(subject("/work/src/a.ts")).toBe("src/a.ts");
  expect(subject("/workshop/a.ts")).toBe("/workshop/a.ts");
});

test("a read shows the lines it got, by their numbers", () => {
  const read = { type: "read", lines: ["a", "b"], cut: false } as const;
  const input = { path: "/work/a.ts" };
  const part = show("read", input, { ...read, first: 9, next: 11 });
  expect(part.bodies).toEqual([code("a\nb\n", "ts", 9)]);
  // A blank last line counts too.
  const lines = ["a", ""];
  const blank = show("read", input, { ...read, lines, first: 1, next: 3 });
  expect(blank.bodies).toEqual([code("a\n\n", "ts", 1)]);
});

test("a read of an image has it to open", () => {
  const image = { id: "i" };
  const view = show("read", { path: "/work/a.png" }, { type: "viewed", image });
  expect(view).toMatchObject({
    bodies: [{ kind: "image", image, name: "a.png" }],
  });
});

test("a finished write or edit names the file it changed", () => {
  const input = {
    path: "a.ts",
    content: "a",
    old_string: "a",
    new_string: "b",
  };
  const edited = { type: "edited", line: 1, before: "a", after: "b" } as const;
  const written = { type: "written", created: true } as const;
  const subjects = (path: string) => [
    show("write", input, { ...written, path }).subject,
    show("edit", input, { ...edited, path }).subject,
  ];
  expect(subjects("/work/a.ts")).toEqual(["a.ts", "a.ts"]);
  expect(subjects("/other/a.ts")).toEqual(["/other/a.ts", "/other/a.ts"]);
});

test("a diff keeps the lines alike and numbers each by its side", () => {
  const lines = diffOf(
    "color=red\nkeep=yes\nport=80\nz\n",
    "color=blue\nsize=2\nkeep=yes\nport=81\nz\n",
    5,
  );
  expect(lines).toEqual([
    { kind: "removed", number: 5, text: "color=red" },
    { kind: "added", number: 5, text: "color=blue" },
    { kind: "added", number: 6, text: "size=2" },
    { kind: "same", number: 7, text: "keep=yes" },
    { kind: "removed", number: 7, text: "port=80" },
    { kind: "added", number: 8, text: "port=81" },
    { kind: "same", number: 9, text: "z" },
  ]);
  // The lines that went away come first, even with none kept between them.
  expect(diffOf("a\nb", "c\nd", null).map(({ text }) => text)).toEqual([
    "a",
    "b",
    "c",
    "d",
  ]);
  // A blank line added after "a", and the last line made blank.
  expect(diffOf("a", "a\n", 1)).toEqual([
    { kind: "same", number: 1, text: "a" },
    { kind: "added", number: 2, text: "" },
  ]);
  expect(diffOf("a", "", 1)).toEqual([
    { kind: "removed", number: 1, text: "a" },
    { kind: "added", number: 1, text: "" },
  ]);
  // A line that is alike counts for one end only.
  expect(diffOf("a", "a\na", null).map(({ kind }) => kind)).toEqual([
    "same",
    "added",
  ]);
});

test("files found are paths, and a pattern or a command is none", () => {
  const paths = ["/work/a.ts", "/etc/b"];
  const output = { type: "files", paths, more: false, skipped: null } as const;
  const view = show("glob", { pattern: "*" }, output);
  expect(view.bodies).toEqual([{ kind: "files", paths: ["a.ts", "/etc/b"] }]);
  expect(show("glob", {}, { ...output, paths: [] }).bodies).toEqual([]);
  const named = ["read", "write", "edit", "show_image", "glob", "grep"];
  expect(named.map((tool) => show(tool, { path: "a" }).file)).toEqual([
    ...[true, true, true, true],
    ...[false, false],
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
  const input = { pattern: "x", path: "/work/src", glob: "*.ts" };
  const view = show("grep", input, output);
  expect([view.place, view.note]).toEqual(["src", "*.ts"]);
  expect(view.bodies).toEqual([
    { kind: "matches", path: "a", matches: matches.slice(0, 2) },
    { kind: "matches", path: "b", matches: [b] },
  ]);
});

test("a search of the web shows its pages, and a fetch where it ended up", () => {
  const url = "https://a.example/";
  const found = { url, title: "", excerpt: "red" };
  const input = { query: "red", domains: ["a.example", "b.example"] };
  expect(
    show("web_search", input, { type: "pages", pages: [found] }),
  ).toMatchObject({
    subject: "red",
    note: "on a.example, b.example",
    // A page without a title goes by its URL.
    bodies: [{ kind: "page", url, title: url, text: "red" }],
  });
  const fetched = { type: "fetched", url, text: "red" } as const;
  const asked = { url: "http://a.example" };
  const page = show("web_fetch", asked, { ...fetched, next: null });
  expect(page.subject).toBe(url);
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
  expect(ran("background").detail).toBe("");
  expect(ended({ code: 0 }).bodies).toEqual([
    code("make", "sh", null),
    { kind: "text", text: "done\n" },
  ]);
});

test("a call that did nothing shows what the agent was told", () => {
  const result = "/work/a.ts: No such file\nTry another";
  const failed = call("read", { status: "failed", result });
  const body = { kind: "text", text: result } as const;
  expect(callView(failed, null, "/work")).toMatchObject({
    detail: "a.ts: No such file",
    bodies: [body],
  });
  // The row names the file already.
  const why = (result: string) =>
    callView(
      call("edit", { input: { path: "a.ts" }, status: "failed", result }),
      null,
      "/work",
    ).detail;
  expect(why("/work/a.ts: No such file")).toBe("No such file");
  expect(why("reading /work/a.ts: No such file")).toBe("No such file");
  expect(why("/work/a.ts is not a file")).toBe("is not a file");
  expect(why("old_string is not in the file")).toBe(
    "old_string is not in the file",
  );
  const unknown = call("fetch", { input: null, result });
  expect(callView(unknown, null, "/work")).toMatchObject({
    verb: "fetch",
    bodies: [body],
  });
  // What only confirms the call is left out.
  const sent = call("notify_user", { result: "Marked" });
  expect(callView(sent, null, "/work").bodies).toEqual([]);
  const input = { title: "Fix the parser" };
  const renamed = call("rename_session", { input, result: "Done." });
  expect(callView(renamed, null, "/work")).toMatchObject({
    verb: "Rename session",
    subject: "Fix the parser",
    bodies: [],
  });
});

test("input that isn't what the tool takes still shows", () => {
  for (const input of [null, "x", [1], { path: 3, command: {} }]) {
    expect(viewOf("edit", input, null, "/work").verb).toBe("Edit");
    expect(viewOf("create_session", input, null, "/work").verb).toBe("Start");
  }
});

test("a newline sent to a command shows, unlike only closing its input", () => {
  const input = { action: "write", process_id: "p" };
  const bodies = (text: string) =>
    show("shell_process", { ...input, text }).bodies;
  expect(bodies("\n")).toEqual([{ kind: "text", text: "↵\n" }]);
  expect(bodies("")).toEqual([]);
});

test("a call of an MCP server's tool names both and shows its arguments once", () => {
  const input = { text: "hello" };
  expect(show("probe__say_it", input)).toMatchObject({
    verb: "Call",
    subject: "say_it",
    note: "on probe",
    bodies: [{ kind: "text", text: JSON.stringify(input, null, 2) }],
  });
  expect(otherArguments("probe__say_it", { ...input })).toEqual([]);
  expect(show("probe__say_it", {}).bodies).toEqual([]);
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

test("a job's approval shows all of it, and its calls name it", () => {
  const create = {
    action: "create",
    schedule: "*/5 * * * *",
    command: "check",
    description: "Watch the log",
  };
  expect(show("cron", create)).toMatchObject({
    verb: "Schedule",
    subject: "Watch the log",
    note: "at */5 * * * *",
    bodies: [{ kind: "code", text: "check" }],
  });
  expect(otherArguments("cron", create)).toEqual([]);
  const { description } = create;
  const input = { action: "delete", job_id: 7 };
  const deleted = { type: "unscheduled", description } as const;
  expect(show("cron", input, deleted)).toMatchObject({
    verb: "Delete job",
    subject: "Watch the log",
  });
  expect(otherArguments("cron", input)).toEqual([
    { name: "job_id", value: "7" },
  ]);
});

test("a job's message shows what it printed or why Ox deleted it", () => {
  const entry = { id: 1, kind: "job", description: "Watch the log" } as const;
  expect(jobView({ ...entry, exit: { code: 1 }, text: "red" })).toMatchObject({
    verb: "Job printed:",
    detail: "exit 1",
    bodies: [{ kind: "text", text: "red" }],
  });
  const text = "Its directory, /a, is gone.";
  expect(jobView({ ...entry, exit: null, text })).toMatchObject({
    verb: "Deleted job:",
    bodies: [{ kind: "text", text }],
  });
});
