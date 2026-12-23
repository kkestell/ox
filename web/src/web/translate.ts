// urd's sessions and items as the page shows them.

import type {
  Approval,
  ProcessRow,
  SessionPhase,
  SessionSummary,
} from "./session";
import type { Entry, ToolStatus } from "./entries";
import type {
  Approval as Asked,
  Item,
  ProcessInfo,
  SessionInfo,
  SessionState,
} from "../shared/urd";

function phaseOf(state: SessionState): SessionPhase {
  if (state === "Starting") return "opening";
  if (state === "Ready") return "ready";
  if (state === "Stopping") return "closing";
  return "Stopped" in state ? "stored" : "running";
}

function failureOf(state: SessionState) {
  if (typeof state === "string" || !("Stopped" in state)) return null;
  const stop = state.Stopped;
  if (typeof stop === "string") return null;
  if ("Failed" in stop) return stop.Failed;
  return "code" in stop.Exited
    ? `The agent exited with code ${stop.Exited.code}.`
    : `The agent was ended by signal ${stop.Exited.signal}.`;
}

export function summaryOf(info: SessionInfo): SessionSummary {
  return {
    id: String(info.id),
    agent: info.harness,
    origin: info.origin,
    cwd: info.directory,
    title: info.title || null,
    // urd keeps no times, but its IDs only grow.
    updatedAt: info.id,
    phase: phaseOf(info.state),
    failure: failureOf(info.state),
    parent: info.parent === null ? null : String(info.parent),
    label: info.parent === null ? null : info.name,
    archived: info.archived,
    mode: info.mode,
    asking: info.asking,
    unread: info.unread,
    processStarts: info.processes
      .filter(({ state }) => typeof state === "string")
      .map(({ started }) => started),
    settings: info.settings,
    pending: info.pending,
    refused: info.refused,
  };
}

export function processOf(info: ProcessInfo): ProcessRow {
  const { id, command, description, started, state } = info;
  const row = {
    processId: id,
    command,
    description,
    startedAt: new Date(started).toISOString(),
  };
  if (typeof state === "string") return { ...row, state };
  const { at, exit, stopped } = state.ended;
  return {
    ...row,
    finishedAt: new Date(at).toISOString(),
    ...(stopped && { stopped }),
    ...("code" in exit
      ? { state: "exited", exitCode: exit.code }
      : { state: "signaled", signal: exit.signal }),
  };
}

export function approvalOf({
  id,
  call,
  tool,
  path,
  arguments: input,
}: Asked): Approval {
  const fields = Object.entries(input).map(([name, value]) => ({
    name,
    value: typeof value === "string" ? value : JSON.stringify(value, null, 2),
  }));
  return { id, call, tool, path, fields };
}

/** The arguments that name what a call is about, in the order tried. */
const subjects = [
  "description",
  "path",
  "file_path",
  "pattern",
  "url",
  "command",
];

/** A tool call's title: its tool, and what the call is about. */
function titleOf(name: string, input: unknown) {
  if (typeof input !== "object" || input === null) return name;
  const fields = new Map<string, unknown>(Object.entries(input));
  for (const key of subjects) {
    const value = fields.get(key);
    if (typeof value === "string" && value !== "") return `${name}: ${value}`;
  }
  return name;
}

const toolStatus: Record<
  Extract<Item, { Tool: unknown }>["Tool"]["status"],
  ToolStatus
> = {
  Pending: "running",
  Running: "running",
  Succeeded: "completed",
  Failed: "failed",
  NotRun: "cancelled",
  Unknown: "cancelled",
};

/** One block of a tool's result: its text, or its JSON if it is something else. */
function blockText(block: unknown) {
  return typeof block === "object" &&
    block !== null &&
    "text" in block &&
    typeof block.text === "string"
    ? block.text
    : JSON.stringify(block, null, 2);
}

/** The item at `position` in its session. */
export function entryOf(position: number, item: Item): Entry {
  const id = position;
  if ("Message" in item) {
    const { from, text, images } = item.Message;
    if (from === "User") return { id, kind: "user", text, images };
    if (from === "Ur") return { id, kind: "notice", text };
    if ("Session" in from) {
      return { id, kind: "message", from: from.Session, text };
    }
    const { description, exit, stopped } = from.Command;
    const succeeded = stopped || ("code" in exit && exit.code === 0);
    return {
      id,
      kind: "tool",
      call: null,
      title: `shell ended: ${description}`,
      status: succeeded ? "completed" : "failed",
      input: null,
      output: text,
    };
  }
  if ("Text" in item) {
    const { text, thinking } = item.Text;
    return { id, kind: thinking ? "thought" : "agent", text };
  }
  if ("Tool" in item) {
    const { id: call, name, arguments: input, status, result } = item.Tool;
    return {
      id,
      kind: "tool",
      call,
      title: titleOf(name, input),
      status: toolStatus[status],
      input: input === null ? null : JSON.stringify(input, null, 2),
      output: result.length === 0 ? null : result.map(blockText).join("\n\n"),
    };
  }
  switch (item.Outcome) {
    case "Completed":
      return { id, kind: "end" };
    case "Interrupted":
      return { id, kind: "notice", text: "Interrupted" };
    case "Truncated":
      return { id, kind: "notice", text: "Output limit reached" };
    default:
      return { id, kind: "error", text: item.Outcome.Failed };
  }
}
