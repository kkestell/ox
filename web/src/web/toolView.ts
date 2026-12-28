// How the page shows a call of one of Ox's tools: its name, what it is about,
// how it went and what opening it shows. Also of an MCP server's. No DOM here.

import type { Exit, Image, Match, Output, ProcessInfo } from "../shared/oxd";
import type { EndedEntry, JobEntry, ToolEntry } from "./entries";
import { languageOf, relative } from "./files";
import type { SessionId } from "./session";

export type ToolIcon =
  | "read"
  | "write"
  | "edit"
  | "files"
  | "search"
  | "image"
  | "web"
  | "shell"
  | "schedule"
  | "directory"
  | "start"
  | "transcript"
  | "message"
  | "stop"
  | "archive"
  | "list"
  | "notify"
  | "other";

export type DiffLine = {
  kind: "same" | "removed" | "added";
  /** Its number in the file, if known. */
  number: number | null;
  text: string;
};

/** A part of what opening a call shows. */
export type Body =
  /** Code, whose lines count from `first` if they have numbers. */
  | { kind: "code"; text: string; language: string; first: number | null }
  | { kind: "diff"; lines: readonly DiffLine[] }
  | { kind: "matches"; path: string; matches: readonly Match[] }
  | { kind: "text"; text: string }
  | { kind: "image"; image: Image; name: string }
  | { kind: "markdown"; text: string }
  /** A page on the web and what it says. */
  | { kind: "page"; url: string; title: string; text: string }
  /** A link to a session. */
  | { kind: "session"; id: SessionId };

export type ToolView = {
  icon: ToolIcon;
  /** What the call does, such as `Read`. */
  verb: string;
  /** What it does that to, or empty. */
  subject: string;
  /** Whether the subject is code, such as a path. */
  code: boolean;
  /** More about the subject, or empty. */
  note: string;
  /** How it went, or empty. */
  detail: string;
  bodies: readonly Body[];
};

type Input = ReadonlyMap<string, unknown>;

type Show = (
  input: Input,
  output: Output | null,
  /** `path` as the user reads it. */
  short: (path: string) => string,
) => Partial<ToolView> & Pick<ToolView, "icon" | "verb">;

function fieldsOf(input: unknown): Input {
  return new Map(
    typeof input === "object" && input !== null ? Object.entries(input) : [],
  );
}

function text(input: Input, name: string) {
  const value = input.get(name);
  return typeof value === "string" ? value : "";
}

function codeOf(path: string, content: string, first: number | null): Body {
  return { kind: "code", text: content, language: languageOf(path), first };
}

/** Text to open, or nothing if it is blank. */
function plain(content: string): Body[] {
  return content.trim() === "" ? [] : [{ kind: "text", text: content }];
}

function markdown(content: string): Body[] {
  return content.trim() === "" ? [] : [{ kind: "markdown", text: content }];
}

/**
 * What one replacement changed: the lines `before` and `after` start and end
 * with alike stay, and the rest of one gave way to the rest of the other.
 * `line` is the number of the first, if known. A final newline that only one
 * of them has shows as a blank line.
 */
export function diffOf(
  before: string,
  after: string,
  line: number | null,
): DiffLine[] {
  const ended = before.endsWith("\n") && after.endsWith("\n");
  const split = (side: string) =>
    (ended ? side.slice(0, -1) : side).split("\n");
  const [old, now] = [split(before), split(after)];
  const most = Math.min(old.length, now.length);
  let start = 0;
  while (start < most && old[start] === now[start]) start += 1;
  let end = 0;
  while (end < most - start && old.at(-1 - end) === now.at(-1 - end)) end += 1;
  const part = (
    kind: DiffLine["kind"],
    lines: readonly string[],
    from: number,
    to: number,
  ) =>
    lines.slice(from, to).map((content, index) => ({
      kind,
      number: line === null ? null : line + from + index,
      text: content,
    }));
  return [
    ...part("same", now, 0, start),
    ...part("removed", old, start, old.length - end),
    ...part("added", now, start, now.length - end),
    ...part("same", now, now.length - end, now.length),
  ];
}

function exitOf(exit: Exit, stopped: boolean) {
  if (stopped) return "stopped";
  if ("signal" in exit) return `signal ${exit.signal}`;
  return exit.code === 0 ? "" : `exit ${exit.code}`;
}

function stateOf({ state }: ProcessInfo) {
  if (typeof state !== "string") {
    return exitOf(state.ended.exit, state.ended.stopped) || "exit 0";
  }
  return state === "stopping" ? "stopping" : "running";
}

const read: Show = (input, output, short) => {
  const path = text(input, "path");
  const view = {
    icon: "read",
    verb: "Read",
    subject: short(path),
    code: true,
  } as const;
  if (output?.type === "viewed") {
    const { image } = output;
    const bodies = [{ kind: "image", image, name: short(path) } as const];
    return { ...view, bodies };
  }
  if (output?.type !== "read" || output.lines.length === 0) return view;
  const { first, lines } = output;
  return {
    ...view,
    bodies: [codeOf(path, lines.map((line) => `${line}\n`).join(""), first)],
  };
};

const write: Show = (input, output, short) => {
  const written = output?.type === "written" ? output : null;
  // The agent's own path can be relative to a directory it has since left.
  const path = written?.path ?? text(input, "path");
  const content = text(input, "content");
  return {
    icon: "write",
    verb: "Write",
    subject: short(path),
    code: true,
    bodies: content === "" ? [] : [codeOf(path, content, 1)],
  };
};

const edit: Show = (input, output, short) => {
  const edited = output?.type === "edited" ? output : null;
  const lines =
    edited !== null
      ? diffOf(edited.before, edited.after, edited.line)
      : diffOf(text(input, "old_string"), text(input, "new_string"), null);
  return {
    icon: "edit",
    verb: "Edit",
    subject: short(edited?.path ?? text(input, "path")),
    code: true,
    bodies: [{ kind: "diff", lines }],
  };
};

/** Where a search looked, unless everywhere in the working directory. */
function scope(input: Input, short: (path: string) => string) {
  const [path, glob] = [text(input, "path"), text(input, "glob")];
  return [path && `in ${short(path)}`, glob].filter(Boolean).join(", ");
}

const missed = (skipped: string | null) =>
  plain(skipped === null ? "" : `Not everything was searched: ${skipped}`);

const glob: Show = (input, output, short) => {
  const view = {
    icon: "files",
    verb: "Find files",
    subject: text(input, "pattern"),
    code: true,
    note: scope(input, short),
  } as const;
  if (output?.type !== "files") return view;
  const { paths, skipped } = output;
  return {
    ...view,
    bodies: [...plain(paths.map(short).join("\n")), ...missed(skipped)],
  };
};

const grep: Show = (input, output, short) => {
  const view = {
    icon: "search",
    verb: "Search",
    subject: text(input, "pattern"),
    code: true,
    note: scope(input, short),
  } as const;
  if (output?.type !== "matches") return view;
  const { matches, skipped } = output;
  const files = Map.groupBy(matches, ({ path }) => path);
  return {
    ...view,
    bodies: [
      ...[...files].map(([path, lines]): Body => ({
        kind: "matches",
        path: short(path),
        matches: lines,
      })),
      ...missed(skipped),
    ],
  };
};

const showImage: Show = (input, _output, short) => ({
  icon: "image",
  verb: "Show",
  subject: short(text(input, "path")),
  code: true,
});

const webSearch: Show = (input, output) => {
  const domains = input.get("domains");
  const view = {
    icon: "web",
    verb: "Search the web for",
    subject: text(input, "query"),
    note: Array.isArray(domains) ? `on ${domains.join(", ")}` : "",
  } as const;
  if (output?.type !== "pages") return view;
  return {
    ...view,
    bodies: output.pages.map(({ url, title, excerpt }): Body => ({
      kind: "page",
      url,
      title: title || url,
      text: excerpt,
    })),
  };
};

const webFetch: Show = (input, output) => {
  const fetched = output?.type === "fetched" ? output : null;
  const url = fetched?.url ?? text(input, "url");
  return {
    icon: "web",
    verb: "Read",
    subject: url,
    code: true,
    bodies:
      fetched === null
        ? []
        : [{ kind: "page", url, title: url, text: fetched.text }],
  };
};

const shell: Show = (input, output) => {
  const ran = output?.type === "ran" ? output : null;
  const state = ran?.process.state;
  const ended = typeof state === "object" ? state.ended : null;
  return {
    icon: "shell",
    verb: text(input, "description"),
    detail: ended === null ? "" : exitOf(ended.exit, ended.stopped),
    bodies: [
      {
        kind: "code",
        text: text(input, "command"),
        language: "sh",
        first: null,
      },
      ...plain(ran?.printed ?? ""),
    ],
  };
};

const shellProcess: Show = (input, output) => {
  // An approval has it, but the agent's own arguments only have an ID.
  const unnamed = text(input, "description") || "a command";
  switch (input.get("action")) {
    case "read": {
      const view = { icon: "shell", verb: "Check" } as const;
      if (output?.type !== "checked") return { ...view, subject: unnamed };
      const { process, printed } = output;
      const subject = process.description;
      return {
        ...view,
        subject,
        detail: stateOf(process),
        bodies: plain(printed),
      };
    }
    case "write": {
      // Shows each newline, as sending one alone answers a prompt.
      const sent = text(input, "text").replaceAll("\n", "↵\n");
      return {
        icon: "shell",
        verb: "Send input to",
        subject: output?.type === "sent" ? output.description : unnamed,
        note: input.get("close_stdin") === true ? "and close its input" : "",
        bodies: sent === "" ? [] : [{ kind: "text", text: sent }],
      };
    }
    case "stop":
      return {
        icon: "stop",
        verb: "Stop",
        subject: output?.type === "stopping" ? output.description : unnamed,
      };
    default: {
      const view = { icon: "list", verb: "List commands" } as const;
      if (output?.type !== "commands") return view;
      const { processes } = output;
      const lines = processes.map((process) => {
        const { description } = process;
        return `${description} (${stateOf(process)})`;
      });
      return {
        ...view,
        bodies: plain(lines.join("\n")),
      };
    }
  }
};

const cron: Show = (input, output) => {
  switch (input.get("action")) {
    case "create":
      return {
        icon: "schedule",
        verb: "Schedule",
        subject: text(input, "description"),
        note: `at ${text(input, "schedule")}`,
        bodies: [
          {
            kind: "code",
            text: text(input, "command"),
            language: "sh",
            first: null,
          },
        ],
      };
    case "delete":
      return {
        icon: "stop",
        verb: "Delete job",
        subject: output?.type === "unscheduled" ? output.description : "",
      };
    default: {
      const jobs = output?.type === "jobs" ? output.jobs : [];
      const lines = jobs.map((job) => `${job.description} (${job.schedule})`);
      return {
        icon: "list",
        verb: "List jobs",
        bodies: plain(lines.join("\n")),
      };
    }
  }
};

const setDirectory: Show = (input, output) => ({
  icon: "directory",
  verb: "Move to",
  subject:
    output?.type === "moved" ? output.directory : text(input, "directory"),
  code: true,
});

const createSession: Show = (input, output) => {
  const settings = [...fieldsOf(input.get("settings")).values()];
  const chosen = [text(input, "harness"), ...settings].filter(Boolean);
  return {
    icon: "start",
    verb: "Start",
    subject: text(input, "name"),
    note: chosen.length === 0 ? "" : `on ${chosen.join(", ")}`,
    bodies: [
      ...markdown(text(input, "message")),
      ...(output?.type === "started"
        ? [{ kind: "session", id: String(output.session) } as const]
        : []),
    ],
  };
};

/** A tool that acts on the session its argument `name` names. */
const onSession =
  (icon: ToolIcon, verb: string, name = "name"): Show =>
  (input) => ({
    icon,
    verb,
    subject: text(input, name),
    bodies: markdown(text(input, "message")),
  });

/** Every tool oxd gives its agents. */
const tools = new Map<string, Show>([
  ["read", read],
  ["write", write],
  ["edit", edit],
  ["glob", glob],
  ["grep", grep],
  ["web_search", webSearch],
  ["web_fetch", webFetch],
  ["shell", shell],
  ["shell_process", shellProcess],
  ["cron", cron],
  ["set_directory", setDirectory],
  ["create_session", createSession],
  ["send_message", onSession("message", "Message", "to")],
  ["interrupt_session", onSession("stop", "Interrupt")],
  ["archive_session", onSession("archive", "Archive")],
  ["unarchive_session", onSession("archive", "Unarchive")],
  ["list_models", () => ({ icon: "list", verb: "List models" })],
  ["list_sessions", () => ({ icon: "list", verb: "List sessions" })],
  [
    "read_session",
    (input) => ({
      icon: "transcript",
      verb: "Read session",
      subject: JSON.stringify(input.get("session") ?? ""),
      note: input.has("before") ? "earlier page" : "",
    }),
  ],
  ["show_image", showImage],
  [
    "rename_session",
    (input) => ({
      icon: "edit",
      verb: "Rename session",
      subject: text(input, "title"),
    }),
  ],
  [
    "notify_user",
    () => ({ icon: "notify", verb: "Will notify you when this turn ends" }),
  ],
]);

export const toolNames = [...tools.keys()];

/** Tools whose results only confirm to the agent what the row says. */
const confirmed = new Set([
  "send_message",
  "interrupt_session",
  "archive_session",
  "unarchive_session",
  "rename_session",
  "notify_user",
]);

const blank = { subject: "", code: false, note: "", detail: "", bodies: [] };

/**
 * How to show a call of the tool `name` with `input` that did `output`, if
 * that is known, in a session that works in `directory`.
 */
export function viewOf(
  name: string,
  input: unknown,
  output: Output | null,
  directory: string,
): ToolView {
  const show = tools.get(name);
  if (show !== undefined) {
    const short = (path: string) => relative(path, directory);
    return { ...blank, ...show(fieldsOf(input), output, short) };
  }
  const given =
    fieldsOf(input).size === 0 ? "" : JSON.stringify(input, null, 2);
  const view = { ...blank, icon: "other", bodies: plain(given) } as const;
  // oxd names an MCP server's tools after the server.
  const end = name.indexOf("__");
  // A call the agent got wrong can name any tool.
  if (end === -1) return { ...view, verb: name };
  const [server, tool] = [name.slice(0, end), name.slice(end + 2)];
  return {
    ...view,
    verb: "Call",
    subject: tool,
    code: true,
    note: `on ${server}`,
  };
}

/** Why a call failed, from `message`, without the `subject` its row names. */
function reasonOf(message: string, subject: string) {
  if (subject === "") return message;
  if (message.startsWith(`${subject} `)) {
    return message.slice(subject.length + 1);
  }
  const named = message.indexOf(`${subject}: `);
  return named === -1 ? message : message.slice(named + subject.length + 2);
}

/** How to show `entry`, which did `output`, if that is known. */
export function callView(
  entry: ToolEntry,
  output: Output | null,
  directory: string,
): ToolView {
  const view = viewOf(entry.name, entry.input, output, directory);
  const told = entry.result ?? "";
  if (output !== null) return view;
  if (entry.status === "failed") {
    const [first = ""] = told.trim().split("\n", 1);
    const message = first.replaceAll(`${directory}/`, "");
    const detail = reasonOf(message, view.subject);
    return { ...view, detail, bodies: [...view.bodies, ...plain(told)] };
  }
  if (confirmed.has(entry.name)) return view;
  return { ...view, bodies: [...view.bodies, ...plain(told)] };
}

/** How to show the end of a shell command. */
export function endedView(entry: EndedEntry): ToolView {
  return {
    ...blank,
    icon: "shell",
    verb: "Ended:",
    subject: entry.description,
    detail: exitOf(entry.exit, entry.stopped),
    bodies: plain(entry.text),
  };
}

/** How to show what a scheduled job printed, or that Ox deleted it. */
export function jobView(entry: JobEntry): ToolView {
  const { description: subject, exit } = entry;
  const view = { ...blank, icon: "schedule", subject } as const;
  const bodies = plain(entry.text);
  return exit === null
    ? { ...view, verb: "Deleted job:", bodies }
    : { ...view, verb: "Job printed:", detail: exitOf(exit, false), bodies };
}

/** The arguments that a call's view shows already, by tool. */
const shown = new Map([
  ["read", ["path"]],
  ["write", ["path", "content"]],
  ["edit", ["path", "old_string", "new_string"]],
  ["glob", ["pattern", "path"]],
  ["grep", ["pattern", "path", "glob"]],
  ["show_image", ["path"]],
  ["web_search", ["query", "domains"]],
  ["web_fetch", ["url"]],
  ["shell", ["command", "description"]],
  ["shell_process", ["action", "description", "text", "close_stdin"]],
  ["cron", ["action", "schedule", "command", "description"]],
  ["set_directory", ["directory"]],
  ["create_session", ["name", "message"]],
]);

/**
 * The arguments in `input` of the tool `name` that its view leaves out, as
 * text, for a user who must know all that a call would do.
 */
export function otherArguments(
  name: string,
  input: Readonly<Record<string, unknown>>,
) {
  // The view of a tool that isn't Ox's shows them all.
  if (!tools.has(name)) return [];
  const seen = shown.get(name) ?? [];
  return Object.entries(input).flatMap(([field, value]) => {
    if (seen.includes(field) || value === false) return [];
    const content =
      typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return content === "{}" ? [] : [{ name: field, value: content }];
  });
}
