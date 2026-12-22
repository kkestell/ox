// What the page shows, and the commands it sends. `connection.ts` keeps the one
// current from urd and carries out the other; `samples.ts` stands in for what
// urd does not have yet.

import type { Entry, TranscriptChange } from "./entries";
import type { Setting } from "./urd";

/** urd's session ID in decimal, or a sample's name. */
export type SessionId = string;

/** The ID of an agent urd runs, such as `claude`. */
export type AgentId = string;

export type AgentStatus =
  /** urd is asking the agent what it offers. */
  | { state: "starting" }
  /** `settings` are those a new session starts on unless the user picks others. */
  | { state: "ready"; settings: readonly Setting[] }
  /** The agent could not be reached, or is not configured. */
  | { state: "unavailable"; message: string };

/** An agent urd runs. */
export type Agent = {
  id: AgentId;
  /** Its display name, such as `Claude Code`. */
  name: string;
  status: AgentStatus;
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

/**
 * How a session's tool calls run: in `manual`, those that change files, run
 * commands, reach the network, or leave the session's directory wait for
 * the user's approval; in `yolo`, every call runs.
 */
export const approvalModes = ["manual", "yolo"] as const;

export type ApprovalMode = (typeof approvalModes)[number];

/** A tool call waiting for the user's approval. */
export type Approval = {
  id: string;
  /** The tool's name, such as `shell`. */
  tool: string;
  /** The directory the call would run in. */
  directory: string;
  /** Its arguments, as indented JSON. */
  input: string;
};

/**
 * A session's shell command: running, or finished. Times are ISO 8601.
 * `stopped` marks one that ended after a stop was asked for.
 */
export type ProcessRow = {
  processId: string;
  command: string;
  description: string;
  startedAt: string;
  state: "waiting" | "background" | "stopping" | "exited" | "signaled";
  finishedAt?: string;
  exitCode?: number;
  signal?: number;
  stopped?: true;
};

/** What a session listing holds for each session. */
export type SessionSummary = {
  id: SessionId;
  /** The agent it runs on. */
  agent: AgentId;
  /** The absolute working directory the session runs in. */
  cwd: string;
  /** What the session is called: the start of its first prompt. */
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
  /**
   * The user stopped its turn and has not prompted it since: it takes no
   * messages or reports until the user does.
   */
  stopped: boolean;
  mode: ApprovalMode;
  /** Whether a tool call of its waits for the user's approval. */
  asking: boolean;
  /**
   * When each of its shell commands still running started, in milliseconds
   * since the Unix epoch, so the page can tell long ones from short.
   */
  processStarts: number[];
  /** The settings it runs on, or last ran on; none before its agent first starts. */
  settings: readonly Setting[];
};

/** A message waiting for the agent: the user's, unless it is `from` a session. */
export type Steer = { from: string | null; text: string };

/** Everything the page needs to show one session. */
export type SessionSnapshot = SessionSummary & {
  entries: readonly Entry[];
  /** Its tool calls waiting for the user's approval, oldest first. */
  approvals: readonly Approval[];
  /** The messages the agent will take next, oldest first. */
  steers: readonly Steer[];
  /** Its shell commands, oldest first; none while it is not open. */
  processes: readonly ProcessRow[];
};

/** The first message on every connection. */
export type Snapshot = {
  type: "snapshot";
  /** The agents urd runs, in its order. */
  agents: readonly Agent[];
  /**
   * The absolute paths of the folders the user added to start sessions in,
   * in the order added. A session's `cwd` need not be one of them.
   */
  workspaces: readonly string[];
  sessions: SessionSummary[];
};

export type SessionEvent =
  /** An agent's status changed; this is the agent whole. */
  | { type: "agent"; agent: Agent }
  /** The workspace list changed; this is the whole new list. */
  | { type: "workspaces"; workspaces: readonly string[] }
  /** A session was added or its summary changed. */
  | { type: "session"; session: SessionSummary }
  // The rest come only for the session the connection watches.
  /** Replaces the session's whole state. */
  | { type: "session.reset"; session: SessionSnapshot }
  /** The session's approvals changed; this is the whole new list. */
  | {
      type: "session.approvals";
      session: SessionId;
      approvals: readonly Approval[];
    }
  /** The steers waiting changed; this is the whole new list. */
  | { type: "session.steers"; session: SessionId; steers: readonly Steer[] }
  /** The session's shell commands changed; this is the whole new list. */
  | {
      type: "session.processes";
      session: SessionId;
      processes: readonly ProcessRow[];
    }
  | { type: "transcript"; session: SessionId; change: TranscriptChange };

export type Command =
  /** Adds the directory at `path`, an absolute path, to the workspaces. */
  | { type: "workspace.add"; path: string }
  /**
   * Removes `path` from the workspaces. Its sessions are untouched, and
   * the page still groups them by their folder.
   */
  | { type: "workspace.remove"; path: string }
  /** Asks an agent again what it offers, once it is unavailable. */
  | { type: "agent.restart"; agent: AgentId }
  /** Creates a session on `agent` in `cwd`, an absolute path, and starts its agent. */
  | {
      type: "session.create";
      agent: AgentId;
      cwd: string;
      mode: ApprovalMode;
    }
  /**
   * Watches a session, or stops watching with `null`. A watch starts with a
   * `session.reset`.
   */
  | { type: "session.watch"; session: SessionId | null }
  /**
   * Sends a prompt: it starts a turn, starting the session's process first if
   * it has none, or steers the turn running. Otherwise urd keeps it until the
   * process can take it.
   */
  | { type: "session.prompt"; session: SessionId; text: string }
  /** Changes one of an idle session's settings. */
  | {
      type: "session.configure";
      session: SessionId;
      setting: string;
      value: string;
    }
  /** Ends a running session's turn and leaves the session open. */
  | { type: "session.cancel"; session: SessionId }
  /** Ends a session's process, with its turn, and stores it. */
  | { type: "session.stop"; session: SessionId }
  /** Archives an idle session, ending its process. */
  | { type: "session.archive"; session: SessionId }
  | { type: "session.unarchive"; session: SessionId }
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
  /** Stops one of an open session's shell commands. */
  | { type: "session.stopProcess"; session: SessionId; process: string };

/** What each command resolves with, where it is more than null. */
type Values = {
  /** The path as listed. */
  "workspace.add": { path: string };
  "session.create": { session: SessionId };
};

export type Result<T extends Command["type"]> = T extends keyof Values
  ? Values[T]
  : null;
