// A session's conversation: an ordered list of entries, one for each of urd's
// items, and the changes that keep it current.

import type { Exit, Image } from "../shared/urd";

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
  /** Present on one that ends a turn. */
  ends?: true;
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
  /** The agent's ID for the call, unique within the turn. */
  call: string;
  /** The tool's name, such as `write`. */
  name: string;
  status: ToolStatus;
  /** The call's input as the agent sent it. */
  input: unknown;
  /** The text the agent got for it. */
  result: string | null;
};

/** The end of a shell command that outlived its call. */
export type EndedEntry = {
  id: EntryId;
  kind: "ended";
  description: string;
  exit: Exit;
  /** Whether it was asked to stop. */
  stopped: boolean;
  /** What it printed. */
  text: string;
};

/** The end of a turn that completed, which shows nothing. */
export type EndEntry = { id: EntryId; kind: "end" };

export type Entry = (
  UserEntry | TextEntry | MessageEntry | ToolEntry | EndedEntry | EndEntry
) & {
  /** A live message keeps its waiting prompt's identity when the agent takes it. */
  prompt?: number;
};

/** What names a call in its session: its turn, the first being 1, and its ID. */
export function callKey(work: number, call: string) {
  return `${work}:${call}`;
}

/** The key of each tool call in `entries`, a transcript from its start. */
export function callKeys(entries: readonly Entry[]) {
  const keys = new Map<EntryId, string>();
  let work = 1;
  for (const entry of entries) {
    if (entry.kind === "tool") keys.set(entry.id, callKey(work, entry.call));
    else if (entry.kind === "end" || ("ends" in entry && entry.ends)) work += 1;
  }
  return keys;
}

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
