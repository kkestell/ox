import { type Preview, previewMarkdown } from "./markdown.ts";
import type { Update } from "./protocol.ts";

export type TranscriptRow = { readonly key: number; readonly kind: "prompt" | "reply"; readonly text: string };
type Tail = { readonly key: number; readonly message_id?: string; readonly text: string; readonly preview: Preview };
export type Transcript = { readonly rows: readonly TranscriptRow[]; readonly tail?: Tail };
export const emptyTranscript: Transcript = { rows: [] };

// A snapshot starts from emptyTranscript; reuse holds the rows shown during refresh.
export function project(current: Transcript, updates: readonly Update[], reuse?: readonly TranscriptRow[]): Transcript {
  let appended: TranscriptRow[] | undefined;
  let previous = current.tail;
  let text = previous?.text ?? "";
  let message_id = previous?.message_id;

  function append(kind: TranscriptRow["kind"], text: string) {
    appended ??= [...current.rows];
    const key = appended.length;
    const old = reuse?.[key];
    appended.push(old?.kind === kind && old.text === text ? old : { key, kind, text });
  }
  function close() {
    if (text.trim()) append("reply", text);
    previous = undefined;
    text = "";
    message_id = undefined;
  }
  for (const update of updates) {
    switch (update.type) {
      case "text_delta":
        if (message_id !== update.message_id) close();
        message_id = update.message_id;
        text += update.text;
        break;
      case "prompt":
        close();
        if (update.from === undefined && update.reports === undefined && update.text?.trim())
          append("prompt", update.text);
        break;
      case "reasoning_delta":
      case "tool_use":
      case "tool_result":
      case "result":
      case "exited":
      case "parked":
        close();
        break;
    }
  }
  const rows = appended ?? current.rows;
  const tail = !text
    ? undefined
    : text === previous?.text
      ? previous
      : {
          key: rows.length,
          message_id,
          text,
          preview: previewMarkdown(text, previous?.preview),
        };
  return rows === current.rows && tail === current.tail ? current : { rows, tail };
}
