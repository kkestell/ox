// oxd's sessions and items as the page shows them.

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
  Message,
  Prompt,
  ProcessInfo,
  Response,
  SessionInfo,
  SessionState,
} from "../shared/oxd";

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
    // oxd keeps no times, but its IDs only grow.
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
    jobs: info.jobs,
    paused: info.paused,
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
  return { id, call, tool, path, input };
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

/**
 * What the agent takes as soon as it can, as the provisional tail of a
 * transcript with `count` recorded items in all.
 */
export function waitingRows(waiting: readonly Prompt[], count: number) {
  return waiting
    .filter(({ queued }) => !queued)
    .map(({ id, message }, index) => messageOf(count + index, message, id));
}

/** The message at `id` in its session. */
function messageOf(id: number, message: Message, prompt?: number): Entry {
  const { from, text, images } = message;
  const identity = prompt === undefined ? { id } : { id, prompt };
  if (from === "User") return { ...identity, kind: "user", text, images };
  if (from === "Ox") return { ...identity, kind: "notice", text };
  if ("Session" in from) {
    return { ...identity, kind: "message", from: from.Session, text };
  }
  if ("PullRequest" in from) {
    return { ...identity, kind: "news", url: from.PullRequest.url, text };
  }
  if ("Job" in from) {
    const { description, exit } = from.Job;
    return { ...identity, kind: "job", description, exit, text };
  }
  const { description, exit, stopped } = from.Command;
  return { ...identity, kind: "ended", description, exit, stopped, text };
}

/** An item of a session. */
export function entryOf({
  position: id,
  work,
  item,
  prompt,
}: Pick<
  Extract<Response, { type: "item" }>,
  "position" | "work" | "item" | "prompt"
>): Entry {
  if ("Message" in item) return messageOf(id, item.Message, prompt);
  if ("Text" in item) {
    const { text, thinking } = item.Text;
    return { id, kind: thinking ? "thought" : "agent", text };
  }
  if ("Tool" in item) {
    const { id: call, name, arguments: input, status, result } = item.Tool;
    return {
      id,
      kind: "tool",
      work,
      call,
      name,
      status: toolStatus[status],
      input,
      result: result.length === 0 ? null : result.map(blockText).join("\n\n"),
    };
  }
  switch (item.Outcome) {
    case "Completed":
      return { id, kind: "end" };
    case "Interrupted":
      return { id, kind: "notice", text: "Interrupted", ends: true };
    case "Truncated":
      return { id, kind: "notice", text: "Output limit reached", ends: true };
    default:
      return { id, kind: "error", text: item.Outcome.Failed, ends: true };
  }
}
