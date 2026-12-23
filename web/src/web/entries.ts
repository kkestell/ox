// A session's conversation: an ordered list of entries, one for each of urd's
// items, and the changes that keep it current.

import type { Image } from "../shared/urd";

/** The entry's position in its transcript, which only grows. */
export type EntryId = number;

/** `cancelled`: the call never ran, or how it ended is unknown. */
export type ToolStatus = "running" | "completed" | "failed" | "cancelled";

/** What the user said. */
export type UserEntry = {
  id: EntryId;
  kind: "user";
  text: string;
  images: readonly Image[];
};

export type TextEntry = {
  id: EntryId;
  /** `agent` and `thought` text is Markdown; the rest is plain text. */
  kind: "agent" | "thought" | "notice" | "error";
  text: string;
};

/** What another session said to this one. */
export type MessageEntry = {
  id: EntryId;
  kind: "message";
  /** The other session's name. */
  from: string;
  /** Markdown. */
  text: string;
};

export type ToolEntry = {
  id: EntryId;
  kind: "tool";
  /** The agent's ID for the call, or null for the end of a shell command. */
  call: string | null;
  title: string;
  status: ToolStatus;
  /** The call's input as the agent sent it, as formatted JSON. */
  input: string | null;
  /** The text the call produced. */
  output: string | null;
};

/** The end of a turn that completed, which shows nothing. */
export type EndEntry = { id: EntryId; kind: "end" };

export type Entry = UserEntry | TextEntry | MessageEntry | ToolEntry | EndEntry;

export type TranscriptChange =
  /** An entry whole: a new one at the end of the transcript, or one's new state. */
  | { type: "set"; entry: Entry }
  /** More streamed text for a text entry. */
  | { type: "append"; id: EntryId; text: string };

/**
 * The transcript after `change`. Never mutates `entries`: returns a new array
 * when anything changed and `entries` itself when nothing did, so a caller can
 * detect a change by identity.
 */
export function applyChange(
  entries: readonly Entry[],
  change: TranscriptChange,
): readonly Entry[] {
  if (change.type === "set") {
    const { entry } = change;
    return entry.id === entries.length
      ? [...entries, entry]
      : entries.with(entry.id, entry);
  }
  const entry = entries[change.id];
  if (entry === undefined || !("text" in entry) || change.text === "") {
    return entries;
  }
  return entries.with(change.id, { ...entry, text: entry.text + change.text });
}
