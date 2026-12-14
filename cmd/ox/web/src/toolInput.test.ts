import {
  Archive,
  FileText,
  Folder,
  Globe,
  Image,
  List,
  ListChecks,
  MessageCircleQuestion,
  MessageSquarePlus,
  MessageSquareText,
  Pencil,
  Reply,
  Search,
  Send,
  Sparkles,
  Square,
  SquarePen,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { expect, it } from "vitest";
import { presentTool, toolInput } from "./toolInput.ts";

const catalog = {
  server: "other_ox",
  names: [
    "shell",
    "shell_process",
    "report_to_parent",
    "notify_user",
    "send_message",
    "interrupt_session",
    "read_session",
    "list_sessions",
    "list_models",
    "create_session",
    "create_top_level_session",
    "archive_session",
    "unarchive_session",
    "new_tool",
  ],
};
const present = (name: string, input: Record<string, unknown> = {}, directory?: string) =>
  presentTool(toolInput(name, input), catalog, directory);

it.each([
  ["shell", "Bash"],
  ["bash", "Bash"],
  ["read", "Read"],
  ["edit", "Edit"],
  ["write", "Write"],
  ["grep", "Grep"],
  ["find", "Glob"],
  ["ls", "LS"],
  ["view_image", "View"],
  ["read_file", "Read"],
  ["write_file", "Write"],
  ["edit_file", "Edit"],
  ["search_web", "WebSearch"],
])("maps native %s to %s", (name, label) => expect(presentTool(toolInput(name, {})).label).toBe(label));

it.each([
  ["Bash", SquareTerminal],
  ["Read", FileText],
  ["Edit", Pencil],
  ["Write", SquarePen],
  ["Grep", Search],
  ["Glob", Folder],
  ["LS", Folder],
  ["View", Image],
  ["WebFetch", Globe],
  ["WebSearch", Globe],
  ["Skill", Sparkles],
  ["AskUserQuestion", MessageCircleQuestion],
  ["TodoWrite", ListChecks],
  ["SendMessage", Send],
  ["ReportToParent", Reply],
  ["ReadSession", MessageSquareText],
  ["ListSessions", List],
  ["ListModels", List],
  ["CreateSession", MessageSquarePlus],
  ["CreateTopLevelSession", MessageSquarePlus],
  ["ArchiveSession", Archive],
  ["UnarchiveSession", Archive],
  ["unknownTool", Wrench],
] as const)("preserves %s and selects its icon", (name, icon) =>
  expect(present(name)).toEqual({ label: name, icon, summary: undefined, message: undefined, oxShell: false }),
);

it("resolves Ox identity only from the catalog, including when it arrives later", () => {
  const text = `${"message".repeat(40)}\nsecond line`;
  for (const name of ["send_message", "mcp__other_ox__send_message"]) {
    const input = toolInput(name, { command: "command", to: "recipient", text });
    expect(presentTool(input)).toMatchObject({
      label: "send_message",
      summary: { kind: "text", text: "command" },
      icon: Wrench,
      message: undefined,
    });
    expect(presentTool(input, catalog)).toMatchObject({
      label: "Send message",
      summary: { kind: "text", text: text.slice(0, 120) },
      icon: Send,
      message: { kind: "send", to: "recipient", text },
    });
  }
  expect(present("mcp__foreign__send_message", { command: "command", to: "recipient", text })).toMatchObject({
    label: "send_message",
    summary: { kind: "text", text: "command" },
    icon: Wrench,
    message: undefined,
  });
  expect(present("mcp__foreign__read").label).toBe("read");
  expect(present("new_tool").label).toBe("New tool");
  expect(toolInput("mcp__foreign__Bash", { command: "cmd" }).command).toBeUndefined();
});

it.each([
  ["shell", "Shell", SquareTerminal],
  ["shell_process", "Shell process", SquareTerminal],
  ["list_models", "List models", List],
  ["list_sessions", "List sessions", List],
  ["notify_user", "Notify user", Wrench],
  ["send_message", "Send message", Send],
  ["interrupt_session", "Interrupt session", Square],
  ["report_to_parent", "Report to parent", Reply],
  ["read_session", "Read session", MessageSquareText],
  ["archive_session", "Archive session", Archive],
  ["unarchive_session", "Unarchive session", Archive],
  ["create_session", "Create session", MessageSquarePlus],
  ["create_top_level_session", "Create top level session", MessageSquarePlus],
] as const)("shows the Ox tool %s as %s with its icon", (name, label, icon) => {
  expect(present(`mcp__other_ox__${name}`)).toMatchObject({ label, icon });
});

it("renders only Ox shell calls with a literal command and a shell summary", () => {
  const args = { command: "printf 'one\\ntwo'", description: "Print two lines" };
  const ox = { server: "ox", names: ["shell"] };
  const managed = toolInput("mcp__ox__shell", args);
  expect(managed.command).toBe(args.command);
  expect(presentTool(managed, ox)).toMatchObject({
    label: "Shell",
    icon: SquareTerminal,
    summary: { kind: "text", text: args.description },
    oxShell: true,
  });
  const foreign = toolInput("mcp__foreign__shell", args);
  expect(foreign.command).toBeUndefined();
  expect(presentTool(foreign, ox)).toMatchObject({
    label: "shell",
    icon: Wrench,
    summary: { kind: "text", text: args.command },
    oxShell: false,
  });
});

const textSummary = (text: string) => ({ kind: "text", text });
const pathSummary = (folder: string, name: string) => ({ kind: "path", folder, name });

it("chooses the first usable string in the stated order", () => {
  const keys = [
    "command",
    "file_path",
    "pattern",
    "path",
    "Path",
    "url",
    "query",
    "prompt",
    "description",
    "skill",
    "name",
    "alpha",
    "zeta",
  ];
  for (const [i, key] of keys.entries()) {
    const input = Object.fromEntries(
      keys
        .slice(i)
        .reverse()
        .map((k) => [k, k]),
    );
    expect(present("Unknown", input).summary).toEqual(
      key === "file_path" || key === "path" || key === "Path" ? pathSummary("", key) : textSummary(key),
    );
  }
  expect(present("Grep", { path: "/repo/src", pattern: "*/*.ts" }).summary).toEqual(textSummary("*/*.ts"));
  for (const name of ["Bash", "shell", "bash"]) {
    expect(present(name, { command: "cmd", description: "describe" }).summary).toEqual(textSummary("describe"));
    expect(present(name, { command: "cmd", description: "\nignored" }).summary).toEqual(textSummary("cmd"));
  }
  expect(present("send_message", { text: "message", recipient: "recipient", prompt: "prompt" }).summary).toEqual(
    textSummary("message"),
  );
  expect(present("create_session", { title: "title", name: "name", prompt: "prompt" }).summary).toEqual(
    textSummary("title"),
  );
  expect(present("create_top_level_session", { title: "title", prompt: "prompt" }).summary).toEqual(
    textSummary("prompt"),
  );
  expect(
    present("Read", {
      command: {},
      file_path: [],
      path: "",
      pattern: " \t\r\nunused",
      url: "  https://example.com \rsecond",
    }).summary,
  ).toEqual(textSummary("https://example.com"));
  expect(present("Read", { path: false, name: " \nnext" }).summary).toBeUndefined();
  expect(present("Read", { path: " first\nsecond" }).summary).toEqual(pathSummary("", "first"));
});

it("shows paths relative to the session's directory", () => {
  expect(present("write_file", { Content: "x", Overwrite: true, Path: "/repo/b.txt" }, "/repo").summary).toEqual(
    pathSummary("", "b.txt"),
  );
  const longDirectory = `/${"a".repeat(125)}`;
  for (const [path, directory, folder, name] of [
    ["/repo/src/deep/notes.md", "/repo", "src/deep/", "notes.md"],
    ["/repo", "/repo", "", "."],
    ["/repo/", "/repo", "", "."],
    ["/repo/sub/", "/repo/", "", "sub/"],
    ["/repo-other/x", "/repo", "/repo-other/", "x"],
    ["/elsewhere/x", "/repo", "/elsewhere/", "x"],
    ["sub/notes.md", "/repo", "sub/", "notes.md"],
    ["notes.md", "/repo", "", "notes.md"],
    ["/repo/notes.md", undefined, "/repo/", "notes.md"],
    ["/repo/notes.md", "/", "repo/", "notes.md"],
    [`${longDirectory}/src/notes.md`, longDirectory, "src/", "notes.md"],
  ] as const) {
    const input = toolInput("Read", { file_path: path });
    expect(presentTool(input, undefined, directory).summary, path).toEqual(pathSummary(folder, name));
  }
});

it("caps a summary at 120 graphemes while keeping literal shell commands", () => {
  const prefix = `${"a".repeat(118)}e\u0301👨‍👩‍👧‍👦`;
  const command = `${prefix}b\r\n  echo hi\n`;
  const input = toolInput("Bash", { command });
  expect(presentTool(input).summary).toEqual(textSummary(prefix));
  const read = toolInput("Read", { file_path: `/repo/${prefix}b` });
  expect(presentTool(read, undefined, "/repo").summary).toEqual(pathSummary("", prefix));
  expect(input.command).toBe(command);
  expect(toolInput("Edit", { body: command }).candidates.body).toBe(prefix);
});

it("retains only message-bearing calls with usable input", () => {
  const message = "  First line\nSecond line\n";
  expect(present("create_session", { name: "worker", title: "Child title", message }).message).toEqual({
    kind: "create",
    name: "worker",
    text: message,
  });
  for (const [name, input] of [
    ["create_session", { name: "worker", title: "title", prompt: message }],
    ["create_session", { title: "title", message }],
    ["create_session", { message }],
    ["send_message", { to: "recipient", text: " " }],
    ["send_message", { text: message }],
    ["SendMessage", { to: "recipient", text: message }],
    ["create_top_level_session", { title: "title", message }],
  ] as const)
    expect(present(name, input).message).toBeUndefined();
});
