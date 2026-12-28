// A session's conversation: an ordered list of entries, one for each of oxd's
// items, and the changes that keep it current.

import type { Exit, Image } from "../shared/oxd";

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
  /** The turn it belongs to, the session's first being 1. */
  work: number;
  /** The agent's ID for the call, unique within the turn. */
  call: string;
  /** The tool's name, such as `write`. */
  name: string;
  status: ToolStatus;
  /** The call's input as the agent sent it. */
  input: unknown;
  /** The text the agent got, omitted for successful calls with recorded output. */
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

/** What a run of a scheduled job printed, or that Ox deleted the job. */
export type JobEntry = {
  id: EntryId;
  kind: "job";
  description: string;
  /** How the run ended, or null if the job was deleted. */
  exit: Exit | null;
  /** What it printed, or why it was deleted. */
  text: string;
};

/** News of a pull request that the agent opened. */
export type NewsEntry = {
  id: EntryId;
  kind: "news";
  /** The pull request's address. */
  url: string;
  text: string;
};

/**
 * Whether the last turn in `entries` failed, which holds the queue and the
 * scheduled jobs until a later one goes well.
 */
export function lastTurnFailed(entries: readonly Entry[]) {
  const last = entries.at(-1);
  return last?.kind === "error" && last.ends === true;
}

/** The end of a turn that completed, which shows nothing. */
export type EndEntry = { id: EntryId; kind: "end" };

export type Entry = (
  | UserEntry
  | TextEntry
  | MessageEntry
  | ToolEntry
  | EndedEntry
  | JobEntry
  | NewsEntry
  | EndEntry
) & {
  /** A live message keeps its waiting prompt's identity when the agent takes it. */
  prompt?: number;
};

/**
 * What names a call in its session: its turn and its ID, which agents can use
 * again in another turn.
 */
export function callKey({ work, call }: { work: number; call: string }) {
  return `${work}:${call}`;
}

export type TranscriptChange =
  /** An entry whole: a new one at the end of the transcript, or one's new state. */
  | { type: "set"; entry: Entry }
  /** More streamed text for a text entry. */
  | { type: "append"; id: EntryId; text: string };

/**
 * The end of a transcript, `entries`, after `change`. A change to an entry
 * before it changes nothing: that one comes as it is once read. Never mutates
 * `entries`: returns a new array when anything changed and `entries` itself
 * when nothing did, so a caller can detect a change by identity.
 */
export function applyChange(
  entries: readonly Entry[],
  change: TranscriptChange,
): readonly Entry[] {
  const id = change.type === "set" ? change.entry.id : change.id;
  const index = id - (entries[0]?.id ?? id);
  if (index < 0) return entries;
  if (change.type === "set") {
    return index === entries.length
      ? [...entries, change.entry]
      : entries.with(index, change.entry);
  }
  const entry = entries[index];
  if (entry === undefined || !("text" in entry) || change.text === "") {
    return entries;
  }
  return entries.with(index, { ...entry, text: entry.text + change.text });
}
