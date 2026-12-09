import { type Preview, previewMarkdown } from "./markdown.ts";
import type { Report, Update } from "./protocol.ts";
import { isShell, type ToolInput, toolInput } from "./toolInput.ts";

export type TextRow = {
  readonly key: number;
  readonly kind: "prompt" | "reply" | "reasoning";
  readonly text: string;
};
type CallState =
  | { readonly kind: "active"; readonly approvals: readonly string[] }
  | { readonly kind: "done" | "failed"; readonly output?: string }
  | { readonly kind: "stopped" };
export type ToolRow = {
  readonly key: number;
  readonly kind: "tool";
  readonly input: ToolInput;
  readonly call: CallState;
};
export type ReceivedRow = Readonly<Report> & { readonly key: number; readonly kind: "received" };
export type TranscriptRow = TextRow | ToolRow | ReceivedRow;
type Tail = { readonly key: number; readonly message_id?: string; readonly text: string } & (
  | { readonly kind: "reply"; readonly preview: Preview }
  | { readonly kind: "reasoning" }
);
export type Transcript = {
  readonly rows: readonly TranscriptRow[];
  readonly unfinished: ReadonlyMap<string, number>;
  readonly tail?: Tail;
};
export const emptyTranscript: Transcript = { rows: [], unfinished: new Map() };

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
  if (first.kind === "active" && second.kind === "active")
    return (
      first.approvals.length === second.approvals.length && first.approvals.every((id) => second.approvals.includes(id))
    );
  if ((first.kind === "done" || first.kind === "failed") && (second.kind === "done" || second.kind === "failed"))
    return first.output === second.output;
  return true;
}

// A snapshot starts from emptyTranscript; reuse holds the rows shown during refresh.
export function project(current: Transcript, updates: readonly Update[], reuse?: readonly TranscriptRow[]): Transcript {
  let changed: TranscriptRow[] | undefined;
  let indexed: Map<string, number> | undefined;
  let previous = current.tail;
  let kind = previous?.kind;
  let text = previous?.text ?? "";
  let message_id = previous?.message_id;

  const rows = () => changed ?? current.rows;
  const mutableRows = () => (changed ??= [...current.rows]);
  const unfinished = () => indexed ?? current.unfinished;
  const mutableIndex = () => (indexed ??= new Map(current.unfinished));
  function append(kind: TextRow["kind"], text: string) {
    const key = rows().length;
    const old = reuse?.[key];
    mutableRows().push(old?.kind === kind && old.text === text ? old : { key, kind, text });
  }
  function received({ from, from_label, from_name, text }: Report) {
    const key = rows().length;
    const old = reuse?.[key];
    mutableRows().push(
      old?.kind === "received" &&
        old.from === from &&
        old.from_label === from_label &&
        old.from_name === from_name &&
        old.text === text
        ? old
        : { key, kind: "received", from, from_label, from_name, text },
    );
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
    return { row, approvals: row.call.approvals };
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
      case "prompt":
        close();
        if (update.from !== undefined) received(update);
        else if (update.reports !== undefined) {
          for (const report of update.reports) received(report);
        } else if (update.text?.trim()) append("prompt", update.text);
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
          call: { kind: "active", approvals: [] },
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
          });
        }
        break;
      }
      case "approval": {
        const request = update.request;
        const id = request && typeof request === "object" && "tool_use_id" in request ? request.tool_use_id : undefined;
        if (typeof id !== "string") break;
        const key = unfinished().get(id);
        if (key === undefined) break;
        const { row, approvals } = active(key);
        if (!approvals.includes(update.request_id))
          mutableRows()[key] = { ...row, call: { kind: "active", approvals: [...approvals, update.request_id] } };
        break;
      }
      case "approval_answered":
      case "approval_cancelled":
        for (const key of unfinished().values()) {
          const { row, approvals } = active(key);
          if (approvals.includes(update.request_id)) {
            mutableRows()[key] = {
              ...row,
              call: { kind: "active", approvals: approvals.filter((id) => id !== update.request_id) },
            };
            break;
          }
        }
        break;
      case "result":
      case "exited":
      case "parked":
        close();
        for (const id of unfinished().keys()) settle(id, { kind: "stopped" });
        break;
    }
  }
  if (reuse && changed) {
    for (const row of changed) {
      const old = reuse[row.key];
      if (row.kind === "tool" && old?.kind === "tool" && equalTool(row, old)) changed[row.key] = old;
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
          ? { ...base, kind, preview: previewMarkdown(text, previous?.kind === "reply" ? previous.preview : undefined) }
          : { ...base, kind };
  return finalRows === current.rows && tail === current.tail
    ? current
    : { rows: finalRows, tail, unfinished: unfinished() };
}
