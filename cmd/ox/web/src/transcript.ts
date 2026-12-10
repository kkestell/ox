import { type ApprovalCard, approvalCard } from "./approval.ts";
import type { FileLinks } from "./files.ts";
import { type Preview, previewMarkdown } from "./markdown.ts";
import type { ListedSession, Report, ShellCompletion, Update } from "./protocol.ts";
import { isShell, type ToolInput, toolInput } from "./toolInput.ts";

type PlainRow<K extends string> = { readonly key: number; readonly kind: K; readonly text: string };
export type ReasoningRow = PlainRow<"reasoning">;
type TextRow = PlainRow<"reply"> | ReasoningRow | PlainRow<"error">;
type PromptRow = {
  readonly key: string;
  readonly kind: "prompt";
  readonly text: string;
  readonly images: readonly string[];
};
type CallState =
  | { readonly kind: "active"; readonly tool_use_id: string }
  | { readonly kind: "done" | "failed"; readonly output?: string; readonly images?: readonly string[] }
  | { readonly kind: "stopped" };
export type ToolRow = {
  readonly key: number;
  readonly kind: "tool";
  readonly input: ToolInput;
  readonly call: CallState;
};
export type ReceivedRow = Readonly<Report> & { readonly key: string; readonly kind: "received" };
type InputRow = PromptRow | ReceivedRow | { key: string; kind: "completion"; completion: ShellCompletion };
export type TranscriptRow = TextRow | ToolRow | InputRow;
export type RowKey = TranscriptRow["key"];
type Tail = { readonly key: number; readonly message_id?: string; readonly text: string } & (
  | { readonly kind: "reply"; readonly preview: Preview; readonly directory?: string }
  | { readonly kind: "reasoning" }
);
export type Transcript = {
  readonly rows: readonly TranscriptRow[];
  readonly unfinished: ReadonlyMap<string, number>;
  readonly approvals: ReadonlyMap<string, ApprovalCard>;
  readonly queued: ReadonlyMap<string, readonly InputRow[]>;
  readonly tail?: Tail;
};
export const emptyTranscript: Transcript = { rows: [], unfinished: new Map(), queued: new Map(), approvals: new Map() };

export function workingSince(
  transcript: Transcript,
  session?: Pick<ListedSession, "state" | "turn_started_at">,
): string | undefined {
  return session?.state === "running" && transcript.unfinished.size === 0 ? session.turn_started_at : undefined;
}

function inputRows(input: Extract<Update, { type: "prompt" | "prompt_queued" | "prompt_cancelled" }>): InputRow[] {
  const key = (index: number) => `input:${input.message_id}:${index}`;
  const received = ({ from, from_label, from_name, text }: Report, index: number): ReceivedRow => ({
    key: key(index),
    kind: "received",
    from,
    from_label,
    from_name,
    text,
  });
  if (input.shell_completion) return [{ key: key(0), kind: "completion", completion: input.shell_completion }];
  if (input.from !== undefined) return [received({ ...input, text: input.text ?? "" }, 0)];
  if (input.reports !== undefined) return input.reports.map(received);
  const text = input.text ?? "";
  const images = input.images ?? [];
  return text.trim() || images.length ? [{ key: key(0), kind: "prompt", text, images }] : [];
}

function equalInput(row: InputRow, old: TranscriptRow | undefined): boolean {
  if (!old || old.key !== row.key || old.kind !== row.kind) return false;
  if (row.kind === "received" && old.kind === "received")
    return (
      row.text === old.text &&
      row.from === old.from &&
      row.from_label === old.from_label &&
      row.from_name === old.from_name
    );
  if (row.kind === "completion" && old.kind === "completion")
    return JSON.stringify(row.completion) === JSON.stringify(old.completion);
  if (row.kind === "prompt" && old.kind === "prompt")
    return (
      row.text === old.text &&
      row.images.length === old.images.length &&
      row.images.every((id, i) => id === old.images[i])
    );
  return false;
}

function equalTool(a: ToolRow, b: ToolRow): boolean {
  const first = a.call;
  const second = b.call;
  if (
    a.input.name !== b.input.name ||
    a.input.command !== b.input.command ||
    JSON.stringify(a.input.candidates) !== JSON.stringify(b.input.candidates) ||
    JSON.stringify(a.input.message) !== JSON.stringify(b.input.message) ||
    first.kind !== second.kind
  )
    return false;
  if (first.kind === "active" && second.kind === "active") return first.tool_use_id === second.tool_use_id;
  if ((first.kind === "done" || first.kind === "failed") && (second.kind === "done" || second.kind === "failed"))
    return first.output === second.output && JSON.stringify(first.images) === JSON.stringify(second.images);
  return true;
}

// A snapshot starts from emptyTranscript; reuse holds the rows shown during refresh.
export function project(
  current: Transcript,
  updates: readonly Update[],
  reuse?: readonly TranscriptRow[],
  links?: FileLinks,
): Transcript {
  let changed: TranscriptRow[] | undefined;
  let indexed: Map<string, number> | undefined;
  let pending: Map<string, readonly InputRow[]> | undefined;
  let requests: Map<string, ApprovalCard> | undefined;
  let previous = current.tail;
  let kind = previous?.kind;
  let text = previous?.text ?? "";
  let message_id = previous?.message_id;
  // A late workspace listing can change even a frozen block's file links.
  if (previous?.kind === "reply" && previous.directory !== links?.directory) previous = undefined;

  const rows = () => changed ?? current.rows;
  const mutableRows = () => (changed ??= [...current.rows]);
  const unfinished = () => indexed ?? current.unfinished;
  const mutableIndex = () => (indexed ??= new Map(current.unfinished));
  const queued = () => pending ?? current.queued;
  const mutableQueue = () => (pending ??= new Map(current.queued));
  const approvals = () => requests ?? current.approvals;
  const mutableApprovals = () => (requests ??= new Map(current.approvals));
  function removeInput(id: string) {
    if (queued().has(id)) mutableQueue().delete(id);
  }
  function append(kind: TextRow["kind"], text: string) {
    const key = rows().length;
    const old = reuse?.[key];
    mutableRows().push(old?.kind === kind && old.text === text ? old : { key, kind, text });
  }
  function close() {
    if (kind && text.trim()) append(kind, text);
    previous = undefined;
    kind = undefined;
    text = "";
    message_id = undefined;
  }
  function active(key: number) {
    const row = rows()[key];
    if (row.kind !== "tool" || row.call.kind !== "active") throw new Error("unfinished call is not active");
    return { row };
  }
  function settle(id: string, call: CallState) {
    const key = unfinished().get(id);
    if (key === undefined) return;
    const { row } = active(key);
    mutableRows()[key] = { ...row, call };
    mutableIndex().delete(id);
  }
  for (const update of updates) {
    switch (update.type) {
      case "text_delta":
      case "reasoning_delta": {
        const next = update.type === "text_delta" ? "reply" : "reasoning";
        if (kind !== next || message_id !== update.message_id) close();
        kind = next;
        message_id = update.message_id;
        text += update.text;
        break;
      }
      case "prompt_queued":
        mutableQueue().set(update.message_id, inputRows(update));
        break;
      case "prompt_cancelled":
        removeInput(update.message_id);
        if (update.error) {
          close();
          append("error", update.error);
        }
        break;
      case "prompt":
        removeInput(update.message_id);
        close();
        for (const row of inputRows(update)) {
          const old = reuse?.[rows().length];
          mutableRows().push(old && equalInput(row, old) ? old : row);
        }
        break;
      case "usage":
      case "context":
        if (kind === "reasoning") close();
        break;
      case "tool_use": {
        close();
        const key = rows().length;
        mutableIndex().set(update.tool_use_id, key);
        mutableRows().push({
          key,
          kind: "tool",
          input: toolInput(update.tool_name, update.input),
          call: { kind: "active", tool_use_id: update.tool_use_id },
        });
        break;
      }
      case "tool_result": {
        close();
        const key = unfinished().get(update.tool_use_id);
        if (key !== undefined) {
          const { row } = active(key);
          settle(update.tool_use_id, {
            kind: update.result.is_error ? "failed" : "done",
            output: isShell(row.input.name) ? update.result.text : undefined,
            images: update.images,
          });
        }
        break;
      }
      case "approval":
        if (!approvals().has(update.request_id)) mutableApprovals().set(update.request_id, approvalCard(update));
        break;
      case "approval_answered":
      case "approval_cancelled":
        if (approvals().has(update.request_id)) mutableApprovals().delete(update.request_id);
        break;
      case "result":
      case "exited":
      case "parked":
        close();
        for (const id of unfinished().keys()) settle(id, { kind: "stopped" });
        if (update.type === "result" && update.result.is_error) append("error", update.result.text || "Turn failed");
        if (update.type === "exited" && update.error?.trim()) append("error", update.error);
        break;
    }
  }
  if (reuse && changed) {
    for (const row of changed) {
      if (row.kind !== "tool") continue;
      const old = reuse[row.key];
      if (old?.kind === "tool" && equalTool(row, old)) changed[row.key] = old;
    }
  }
  const finalRows = rows();
  const base = { key: finalRows.length, message_id, text };
  const tail: Tail | undefined =
    !text || !kind
      ? undefined
      : text === previous?.text
        ? previous
        : kind === "reply"
          ? {
              ...base,
              kind,
              directory: links?.directory,
              preview: previewMarkdown(text, links, previous?.kind === "reply" ? previous.preview : undefined),
            }
          : { ...base, kind };
  return finalRows === current.rows &&
    tail === current.tail &&
    queued() === current.queued &&
    approvals() === current.approvals
    ? current
    : { rows: finalRows, tail, unfinished: unfinished(), queued: queued(), approvals: approvals() };
}
