// A session's transcript as rows, after OxKit's Transcript.swift, and the
// snapshot of the session the page's store holds.
import { appendChunk, type Chunker, isBlank, newChunker, openChunk } from "./markdownIt.ts";
import type {
  ApprovalRequest,
  ContextUsage,
  Methods,
  ModelEffort,
  Prompt,
  Settings,
  Update,
  UsageWindow,
} from "./protocol.ts";
import { compactInput, type OxTools, oxName, stringFields, toolCommand } from "./toolInput.ts";

// Outcome is how a tool call ends: running until its result, done or failed
// by its result, or stopped when its turn or process ended first.
export type Outcome = "running" | "done" | "failed" | "stopped";

// Status is what a tool row shows: its outcome, or waiting while it runs and
// an approval waiting on the user names it.
export type Status = Outcome | "waiting";

// Shell is a shell call's command and, once it returns, its result's text,
// which its row shows opened.
export type Shell = { command: string; output?: string };

// Tool is a tool call. tool is the tool's name as the harness gives it, and
// input the call's compactInput. images are the IDs of the images its result
// returned. Only a shell call keeps its result's text.
export type Tool = {
  id: string;
  tool: string;
  input: Readonly<Record<string, string>>;
  outcome: Outcome;
  images: readonly string[];
  shell?: Shell;
};

// Row is one row of the transcript, the unit the view lays out. A long reply
// is several rows, one per Markdown chunk. input is the user's prompt text;
// received a message or report from another session, by its sender's label;
// inputImages a prompt's image IDs, after its text, first when the prompt's
// text is blank and the images are its first row; reply a closed chunk of
// the reply; replyTail the reply's open text. A row retains its ID as its text grows or tool settles.
export type Row = { readonly id: number } & (
  | { kind: "input"; text: string }
  | { kind: "received"; from: string; text: string }
  | { kind: "inputImages"; images: readonly string[]; first: boolean }
  | { kind: "reply"; text: string }
  | { kind: "replyTail"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; tool: Tool }
  | { kind: "error"; text: string }
);

type Kind = Row extends infer R ? (R extends Row ? Omit<R, "id"> : never) : never;

// Message is a send_message call's recipient, a session ID, and its text.
export type Message = { to: string; text: string };

// detail is what a call shows beyond its label and summary: a shell call's
// command and output, or a send_message call's message.
export function toolDetail(
  tool: Tool,
  ox: OxTools,
): { kind: "shell"; shell: Shell } | { kind: "message"; message: Message } | undefined {
  if (tool.shell) return { kind: "shell", shell: tool.shell };
  const { to, text } = tool.input;
  if (oxName(ox, tool.tool) === "send_message" && to !== undefined && text !== undefined) {
    return { kind: "message", message: { to, text } };
  }
  return undefined;
}

// sentMessage is a send_message call's message while the call runs or once
// it succeeds. A send that fails or is stopped has none, so it shows as a
// tool call that says which.
export function sentMessage(tool: Tool, ox: OxTools): Message | undefined {
  const detail = toolDetail(tool, ox);
  if (detail?.kind !== "message" || (tool.outcome !== "running" && tool.outcome !== "done")) return undefined;
  return detail.message;
}

// toolStatus takes the IDs of the tool calls whose approvals wait on the user.
export function toolStatus(tool: Tool, awaiting: ReadonlySet<string>): Status {
  return tool.outcome === "running" && awaiting.has(tool.id) ? "waiting" : tool.outcome;
}

// isBlankRow is whether the row is reply text that holds only whitespace.
export const isBlankRow = (row: Row) => row.kind === "replyTail" && isBlank(row.text);

// Gap is the space above a row: none, a prompt's images under its text, a
// reply chunk under the chunk before it, a tool call under another, or the
// space between separate items.
export type Gap = "none" | "images" | "chunk" | "tool" | "item";

// gapAbove is the space above a row. A reply's chunks sit as far apart as the
// blocks within a chunk, and a run of tool calls stays compact; a sent
// message is not part of the run. Any other change from one item to the next
// opens a wider gap, so separate items read as separate.
export function gapAbove(row: Row, previous: Row | undefined, ox: OxTools): Gap {
  if (!previous || isBlankRow(row)) return "none";
  if ((previous.kind === "input" || previous.kind === "received") && row.kind === "inputImages" && !row.first) {
    return "images";
  }
  if (previous.kind === "reply" && (row.kind === "reply" || row.kind === "replyTail")) return "chunk";
  if (
    previous.kind === "tool" &&
    row.kind === "tool" &&
    !sentMessage(previous.tool, ox) &&
    !sentMessage(row.tool, ox)
  ) {
    return "tool";
  }
  return "item";
}

// Excerpt is text split for a row that opens: its first nonblank line,
// trimmed, which the row shows closed, and the text after it.
export type Excerpt = { first: string; rest: string };

export function excerpt(text: string): Excerpt {
  const lines = text.split("\n");
  const i = lines.findIndex((line) => !isBlank(line));
  if (i < 0) return { first: "", rest: "" };
  return {
    first: lines[i].trim(),
    rest: lines
      .slice(i + 1)
      .join("\n")
      .trim(),
  };
}

// Approval is a tool call waiting on the user's answer.
export type Approval = { id: string; request: ApprovalRequest };

// SessionSnapshot is a loaded session as the page's store holds it: its
// settings, and the rows, queue, approvals, and usage its Transcript
// publishes. pending is the model and effort the user chose that the harness
// has not applied yet. usage is the windows of the latest usage update,
// shortest first, and context the latest context usage, absent when the
// harness does not know it. taken holds the message ID of every prompt the
// transcript shows, which tells a prompt it shows from one oxd dropped.
export type Transcript = {
  rows: Row[];
  approvals: Approval[];
  queued: Prompt[];
  usage?: UsageWindow[];
  context?: ContextUsage;
  taken: Record<string, true>;
  lastUserPrompt?: string;
  nextID: number;
  reply?: Chunker;
  // Row indices are stable: only the open reply at the end can be removed.
  tools: Record<string, number[]>;
  running: Record<number, true>;
};
export type SessionSnapshot = Transcript & { settings: Settings; pending?: ModelEffort };
export const settingsOf = (p: Settings): Settings => ({
  model: p.model,
  effort: p.effort,
  permission_mode: p.permission_mode,
});
type SessionResult = Methods["session/get"][1];

export function transcriptOf(result?: Pick<SessionResult, "history" | "queued" | "approvals">): Transcript {
  const transcript: Transcript = { rows: [], approvals: [], queued: [], taken: {}, nextID: 0, tools: {}, running: {} };
  if (result) {
    for (const update of result.history) apply(transcript, update);
    transcript.queued = result.queued;
    transcript.approvals = result.approvals.map((a) => ({ id: a.request_id, request: a.request }));
  }
  return transcript;
}
export function snapshotOf(result: SessionResult): SessionSnapshot {
  return { ...transcriptOf(result), settings: settingsOf(result), pending: result.pending };
}

// Apply the same reducer to a snapshot's history and a live Solid store draft.
export function apply(t: Transcript, update: Update) {
  switch (update.type) {
    case "prompt":
      closeReply(t);
      appendInput(t, update);
      t.taken[update.message_id] = true;
      if (!update.from && !update.reports) t.lastUserPrompt = update.message_id;
      t.queued = t.queued.filter((p) => p.message_id !== update.message_id);
      break;
    case "prompt_queued":
      t.queued.push(update);
      break;
    case "prompt_cancelled":
      t.queued = t.queued.filter((p) => p.message_id !== update.message_id);
      break;
    case "text_delta":
      appendReply(t, update.text);
      break;
    case "reasoning_delta": {
      closeReply(t);
      const last = t.rows.at(-1);
      if (last?.kind === "reasoning") last.text += update.text;
      else append(t, { kind: "reasoning", text: update.text });
      break;
    }
    case "tool_use": {
      closeReply(t);
      const strings = stringFields(update.input);
      const command = toolCommand(update.tool_name, strings);
      const tool: Tool = {
        id: update.tool_use_id,
        tool: update.tool_name,
        input: compactInput(update.tool_name, strings),
        outcome: "running",
        images: [],
        ...(command === undefined ? {} : { shell: { command } }),
      };
      const index = t.rows.length;
      append(t, { kind: "tool", tool });
      const key = `tool:${tool.id}`;
      t.tools[key] ??= [];
      t.tools[key].push(index);
      t.running[index] = true;
      break;
    }
    case "tool_result":
      for (const index of t.tools[`tool:${update.tool_use_id}`] ?? []) {
        const row = t.rows[index];
        if (row.kind !== "tool") continue;
        row.tool.outcome = update.result.is_error ? "failed" : "done";
        if (update.images?.length) row.tool.images = update.images;
        if (row.tool.shell) row.tool.shell.output = update.result.text;
        delete t.running[index];
      }
      break;
    case "result":
      end(t);
      if (update.result.is_error) append(t, { kind: "error", text: update.result.text });
      break;
    case "exited":
      end(t);
      append(t, { kind: "error", text: update.error });
      break;
    case "parked":
      end(t);
      break;
    case "approval":
      if (!t.approvals.some((a) => a.id === update.request_id))
        t.approvals.push({ id: update.request_id, request: update.request });
      break;
    case "approval_answered":
    case "approval_cancelled":
      t.approvals = t.approvals.filter((a) => a.id !== update.request_id);
      break;
    case "usage":
      t.usage = update.usage;
      break;
    case "context":
      t.context = update.context;
      break;
  }
}
function end(t: Transcript) {
  closeReply(t);
  for (const index of Object.keys(t.running)) {
    const row = t.rows[Number(index)];
    if (row.kind === "tool") row.tool.outcome = "stopped";
  }
  t.running = {};
}
function append(t: Transcript, kind: Kind, id?: number) {
  t.rows.push({ ...kind, id: id ?? t.nextID++ } as Row);
}
function appendReply(t: Transcript, text: string) {
  const last = t.rows.at(-1);
  const tail = last?.kind === "replyTail" ? last : undefined;
  t.reply ??= newChunker();
  const chunks = appendChunk(t.reply, text);
  if (tail && chunks.length === 0) {
    tail.text = openChunk(t.reply);
    return;
  }
  if (tail) t.rows.pop();
  let id = tail?.id;
  for (const chunk of chunks) {
    append(t, { kind: "reply", text: chunk }, id);
    id = undefined;
  }
  append(t, { kind: "replyTail", text: openChunk(t.reply) }, id);
}
function closeReply(t: Transcript) {
  if (!t.reply) return;
  const tail = t.rows.pop();
  const rest = openChunk(t.reply);
  t.reply = undefined;
  if (!isBlank(rest)) append(t, { kind: "reply", text: rest }, tail?.id);
}
function appendInput(t: Transcript, input: Prompt) {
  const count = t.rows.length;
  const text = input.text ?? "";
  const images = input.images ?? [];
  if (input.reports)
    for (const report of input.reports) append(t, { kind: "received", from: report.from_label, text: report.text });
  else if (input.from_label !== undefined) append(t, { kind: "received", from: input.from_label, text });
  else if (!images.length || !isBlank(text)) append(t, { kind: "input", text });
  if (images.length) append(t, { kind: "inputImages", images, first: t.rows.length === count });
}
