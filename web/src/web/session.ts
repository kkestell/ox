// What the page shows, and the commands it sends. `connection.ts` keeps the one
// current from oxd and carries out the other.

import type { Entry, TranscriptChange } from "./entries";
import type { Seen } from "./repositories";
import type {
  ApprovalMode,
  ChangedFile,
  Comparison,
  Diff,
  FolderEntry,
  HarnessModel,
  JobInfo,
  McpServer,
  McpServerDraft,
  Model,
  Output,
  ProcessInfo,
  Prompt,
  Purpose,
  Setting,
  Skill,
  Usage,
  Workspace,
} from "../shared/oxd";

/**
 * How many of a transcript's entries to ask for at a time: a few screens of
 * them, which even a slow link brings at once.
 */
export const pageEntries = 32;

/** oxd's session ID in decimal. */
export type SessionId = string;

/** The ID of an agent oxd runs, such as `claude`. */
export type AgentId = string;

/** An agent oxd runs. */
export type Agent = {
  id: AgentId;
  /** Its display name, such as `Claude Code`. */
  name: string;
};

export type SessionPhase =
  /** It has no process; a prompt starts one. */
  | "stored"
  /** Its process is starting. */
  | "opening"
  /** Its process is running and idle. */
  | "ready"
  /** A prompt is in flight. */
  | "running"
  /** Its process is ending. */
  | "closing";

/** A tool call waiting for the user's approval. */
export type Approval = {
  id: string;
  /** The `call` of its entry in the turn under way, which can come later. */
  call: string;
  /** The tool's name, such as `write`. */
  tool: string;
  /** The file or directory the call would use. */
  path: string;
  input: Readonly<Record<string, unknown>>;
};

/** The newest message of a session's transcript to have the words of a search. */
export type Passage = {
  session: SessionId;
  /** Its entry's ID. */
  entry: number;
  /** Whether the user wrote it. */
  user: boolean;
  /** The part of it around the words, on one line. */
  excerpt: string;
};

/** An entry of a transcript, or a line of a file, and how often it matches. */
export type Hit = { readonly entry: number; readonly count: number };

/** What a session listing holds for each session. */
export type SessionSummary = {
  id: SessionId;
  /** The agent it runs on. */
  agent: AgentId;
  /** The absolute directory the session started in, which it lists under. */
  origin: string;
  /** The absolute directory its tools work in, which its agent can change. */
  cwd: string;
  /** The title it was given, or else the start of its first prompt. */
  title: string | null;
  /** Orders sessions, the latest highest. */
  updatedAt: number;
  phase: SessionPhase;
  /** Why its agent ended, if it ended badly. */
  failure: string | null;
  /** The session that started it, if one did. */
  parent: SessionId | null;
  /** The name its parent gave it, if it is a child. */
  label: string | null;
  /** Archived sessions refuse messages and leave the session lists. */
  archived: boolean;
  mode: ApprovalMode;
  /** Whether a tool call of its waits for the user's approval. */
  asking: boolean;
  /** The ID of what the user has yet to see of it, if anything. */
  unread: string | null;
  /**
   * When each of its shell commands still running started, in milliseconds
   * since the Unix epoch, so the page can tell long ones from short.
   */
  processStarts: number[];
  /** Its shell commands, oldest first. */
  processes: readonly ProcessInfo[];
  /** Its scheduled jobs, oldest first. */
  jobs: readonly JobInfo[];
  /** Whether the user stopped it and has not prompted it since, which holds its jobs. */
  paused: boolean;
  /** The settings it runs on, or last ran on; none before its agent first starts. */
  settings: readonly Setting[];
  /**
   * The values the user chose since for the settings with these IDs. The
   * agent applies them once idle, before it begins work on another message.
   */
  pending: Readonly<Record<string, string>>;
  /** Why its agent didn't apply a choice, until the user's next. */
  refused: string | null;
  /**
   * The percentage of its context window that the conversation takes up on the
   * model in `settings`, if its agent has told.
   */
  context: number | null;
};

/** Everything the page needs to show one session. */
export type SessionSnapshot = SessionSummary & {
  /** The end of its transcript, which starts at the entry with ID 0. */
  entries: readonly Entry[];
  /** What the tool calls in it did, by `callKey`. A call's can come before its entry. */
  outputs: ReadonlyMap<string, Output>;
  /** Its tool calls waiting for the user's approval, oldest first. */
  approvals: readonly Approval[];
  /** The messages its agent has yet to take, oldest first. */
  waiting: readonly Prompt[];
};

/** The first message on every connection. */
export type Snapshot = {
  type: "snapshot";
  /** The agents oxd runs, in its order. */
  agents: readonly Agent[];
  /** The models the user chose to pick from for their sessions; none for all. */
  chosen: readonly HarnessModel[];
  /** Every workspace, in no order. Each session without a parent started in one. */
  workspaces: readonly Workspace[];
  sessions: SessionSummary[];
  /** How much of each subscription is used, where an agent has told. */
  usage: readonly Usage[];
};

export type SessionEvent =
  /** The workspace list changed; this is the whole new list. */
  | { type: "workspaces"; workspaces: readonly Workspace[] }
  /** A session was added or its summary changed. */
  | { type: "session"; session: SessionSummary }
  /** These sessions were deleted for good. */
  | { type: "sessions.deleted"; sessions: readonly SessionId[] }
  /** The usage of a subscription changed; this is the whole new list. */
  | { type: "usage"; usage: readonly Usage[] }
  /** oxd looked at a repository again. One without checkouts is gone. */
  | { type: "repository"; repository: Seen }
  // The rest come only for the session the connection watches.
  /** Replaces the session's whole state. */
  | { type: "session.reset"; session: SessionSnapshot }
  /** The entries just before those the page has, and what their calls did. */
  | {
      type: "session.earlier";
      session: SessionId;
      entries: readonly Entry[];
      outputs: ReadonlyMap<string, Output>;
    }
  /** The session's approvals changed; this is the whole new list. */
  | {
      type: "session.approvals";
      session: SessionId;
      approvals: readonly Approval[];
    }
  /** The messages waiting changed; this is the whole new list. */
  | { type: "session.waiting"; session: SessionId; waiting: readonly Prompt[] }
  /** A tool call did something. */
  | { type: "session.output"; session: SessionId; key: string; output: Output }
  | { type: "transcript"; session: SessionId; change: TranscriptChange };

export type Command =
  /** Adds the directory at `path`, an absolute path, to the workspaces. */
  | { type: "workspace.add"; path: string }
  /** Changes what the user calls the workspace at `path`; null for its folder's name. */
  | { type: "workspace.rename"; path: string; name: string | null }
  /** Removes a workspace, which no session may have started in. */
  | { type: "workspace.remove"; path: string }
  /** Asks an agent which models it offers. */
  | { type: "agent.models"; agent: AgentId }
  /** Asks which skills the user can run in `cwd`, an absolute path. */
  | { type: "skills.list"; cwd: string }
  /** Has oxd look again at the repositories that `directories` are in. */
  | { type: "repositories.refresh"; directories: readonly string[] }
  /** Asks which files differ in the checkout that `cwd` is in. */
  | { type: "changes.list"; cwd: string; comparison: Comparison }
  /** Asks how one of them does. */
  | {
      type: "changes.diff";
      cwd: string;
      comparison: Comparison;
      file: ChangedFile;
    }
  /** Lists what is in the folder at `path`, an absolute path. */
  | { type: "folder.list"; path: string }
  /** Reads the file at `path`, an absolute path. */
  | { type: "file.read"; path: string }
  /** Finds the files that `paths` name to the agent of a session in `cwd`. */
  | { type: "files.find"; cwd: string; paths: readonly string[] }
  /** Asks which models the user chose. */
  | { type: "models.chosen"; purpose: Purpose }
  /** Replaces them. */
  | {
      type: "models.choose";
      purpose: Purpose;
      models: readonly HarnessModel[];
    }
  /** Reads the code that pairs a device. */
  | { type: "devices.pairing" }
  /** Disconnects every device and replaces the code. */
  | { type: "devices.unpair" }
  /**
   * Finds the transcripts of the sessions without a parent in which a message
   * has every word of `text`.
   */
  | { type: "sessions.search"; text: string }
  /** Finds the phrase `text` in what was said in a session. */
  | { type: "session.find"; session: SessionId; text: string }
  /** Asks whether the user saved a key for Brave Search. */
  | { type: "search.key" }
  /** Replaces it, once a search with it works. */
  | { type: "search.saveKey"; key: string }
  | { type: "search.removeKey" }
  | { type: "servers.read" }
  /** Adds an MCP server, or replaces one, once it starts and lists its tools. */
  | {
      type: "servers.save";
      replaces: string | null;
      server: McpServerDraft;
    }
  | { type: "servers.switch"; name: string; on: boolean }
  | { type: "servers.remove"; name: string }
  /**
   * Creates a session on `agent` in `cwd`, an absolute path, with `text` and
   * `images` as its first prompt, once its agent runs on `settings`, values by
   * setting ID. If it can't, there is no session.
   */
  | {
      type: "session.create";
      agent: AgentId;
      cwd: string;
      settings: Record<string, string>;
      mode: ApprovalMode;
      text: string;
      /** Files in base64. */
      images: readonly string[];
    }
  /**
   * Watches a session, or stops watching with `null`. A watch starts with a
   * `session.reset`, which has only the newest entries.
   */
  | { type: "session.watch"; session: SessionId | null }
  /**
   * Reads more of the watched session's entries, up to `count` before the one
   * with the ID `before`. They come in a `session.earlier`, unless the watch
   * ends first, with its connection or for another.
   */
  | {
      type: "session.readEarlier";
      session: SessionId;
      before: number;
      count: number;
    }
  /**
   * Sends a prompt: it starts a turn, starting the session's process first if
   * it has none, or steers the turn running, unless it is `queued` for a turn
   * of its own. Otherwise oxd keeps it until the process can take it.
   */
  | {
      type: "session.prompt";
      session: SessionId;
      text: string;
      images: readonly string[];
      queued: boolean;
    }
  /** Replaces a queued prompt, which keeps its place, unless its turn began. */
  | {
      type: "session.editPrompt";
      session: SessionId;
      prompt: number;
      text: string;
      images: readonly string[];
    }
  /** Drops a queued prompt, unless its turn began. */
  | { type: "session.removePrompt"; session: SessionId; prompt: number }
  /** Changes one of an idle session's settings. */
  | {
      type: "session.configure";
      session: SessionId;
      setting: string;
      value: string;
    }
  /** Ends a running session's turn and leaves the session open. */
  | { type: "session.cancel"; session: SessionId }
  /** Archives an idle session, ending its process. */
  | { type: "session.archive"; session: SessionId }
  | { type: "session.unarchive"; session: SessionId }
  /** Gives a session that is no child the user's `title`. */
  | { type: "session.rename"; session: SessionId; title: string }
  /** Deletes an idle session and its children for good. */
  | { type: "session.delete"; session: SessionId }
  /** Sets a session's approval mode, for the tool calls that come after. */
  | { type: "session.mode"; session: SessionId; mode: ApprovalMode }
  /** Runs a tool call waiting for approval. */
  | { type: "session.allow"; session: SessionId; approval: string }
  /** Refuses a tool call waiting for approval, telling the agent `reason`, if not blank. */
  | {
      type: "session.deny";
      session: SessionId;
      approval: string;
      reason: string;
    }
  /** Marks a session's `unread` read, unless it has changed since. */
  | { type: "session.read"; session: SessionId; unread: string }
  /** Stops one of a session's shell commands. */
  | { type: "session.stopProcess"; session: SessionId; process: string }
  /** Deletes one of a session's scheduled jobs, and stops any run of it. */
  | { type: "session.deleteJob"; session: SessionId; job: number };

/** What a file holds: text, or an image, whose file is in base64. */
export type Contents = { text: string } | { image: string };

/** What each command resolves with, where it is more than null. */
type Values = {
  /** The path as listed. */
  "workspace.add": { path: string };
  "agent.models": { models: readonly Model[] };
  "skills.list": { skills: readonly Skill[] };
  "changes.list": { files: readonly ChangedFile[] };
  "changes.diff": { diff: Diff };
  /** In no order. */
  "folder.list": { entries: readonly FolderEntry[] };
  "file.read": { contents: Contents };
  /** The absolute path of each, or null where it doesn't name just one file. */
  "files.find": { files: readonly (string | null)[] };
  "models.chosen": { models: readonly HarnessModel[] };
  /** Null if oxd has no port for devices. */
  "devices.pairing": { code: string | null };
  "devices.unpair": { code: string | null };
  /** At most one per session, the newest session's first. */
  "sessions.search": { passages: readonly Passage[] };
  /** Newest first. */
  "session.find": { hits: readonly Hit[] };
  "search.key": { saved: boolean };
  "search.saveKey": { saved: boolean };
  "search.removeKey": { saved: boolean };
  "servers.read": { servers: readonly McpServer[] };
  "servers.save": { servers: readonly McpServer[] };
  "servers.switch": { servers: readonly McpServer[] };
  "servers.remove": { servers: readonly McpServer[] };
  "session.create": { session: SessionId };
};

export type Result<T extends Command["type"]> = T extends keyof Values
  ? Values[T]
  : null;
