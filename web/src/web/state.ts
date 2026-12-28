// What the page knows of oxd: kept current from the connection's messages
// alone, by `receive`. No DOM here, so tests run it under Bun.

import type {
  Agent,
  SessionEvent,
  SessionId,
  SessionSnapshot,
  SessionSummary,
  Snapshot,
} from "./session";
import type {
  HarnessModel,
  PullRequests,
  Usage,
  Workspace,
} from "../shared/oxd";
import { applyChange } from "./entries";
import type { Repositories } from "./repositories";

export type ServerState = {
  /** The agents oxd runs, in its order. */
  agents: readonly Agent[];
  /** The models the user chose to pick from for their sessions; none for all. */
  chosen: readonly HarnessModel[];
  workspaces: readonly Workspace[];
  sessions: ReadonlyMap<SessionId, SessionSummary>;
  /** How much of each subscription is used, where an agent has told. */
  usage: readonly Usage[];
  /** Null until oxd has looked at GitHub. */
  pullRequests: PullRequests | null;
  /** The Git repositories oxd has looked at, by ID. */
  repositories: Repositories;
  /** Whether oxd has looked at all those the page shows directories of. */
  surveyed: boolean;
  /** The watched session, from its latest reset and the events since. */
  watched: SessionSnapshot | null;
  /**
   * How many transcripts this page has begun. One shown under one count is
   * never a continuation of one under another.
   */
  resets: number;
};

/**
 * `next`, a session's newest entries, after the earlier ones of `last`, or
 * null if some between them are missing.
 */
function join(last: SessionSnapshot, next: SessionSnapshot) {
  const first = last.entries[0]?.id ?? 0;
  const kept = (next.entries[0]?.id ?? 0) - first;
  if (kept < 0 || kept > last.entries.length) return null;
  // One that was seen waiting keeps its prompt's identity, and so its row.
  const entries = next.entries.map((entry, index) => {
    const prompt = last.entries[kept + index]?.prompt;
    return prompt === undefined ? entry : { ...entry, prompt };
  });
  return {
    ...next,
    entries: [...last.entries.slice(0, kept), ...entries],
    outputs: new Map([...last.outputs, ...next.outputs]),
  };
}

/**
 * The state after `message`. `watching` is the session this browser last
 * asked to watch: only its reset applies, so a reset for a watch it has since
 * moved away from is ignored.
 */
export function receive(
  state: ServerState | null,
  message: Snapshot | SessionEvent,
  watching: SessionId | null,
): ServerState | null {
  if (message.type === "snapshot") {
    // Kept across a reconnect, so the reader's place holds until its reset.
    const last = state?.watched;
    const listed = message.sessions.find(({ id }) => id === last?.id);
    return {
      agents: message.agents,
      chosen: message.chosen,
      workspaces: message.workspaces,
      sessions: new Map(
        message.sessions.map((session) => [session.id, session]),
      ),
      usage: message.usage,
      pullRequests: message.pullRequests,
      repositories: new Map(),
      surveyed: false,
      watched: last && listed ? { ...last, ...listed } : null,
      resets: state?.resets ?? 0,
    };
  }
  if (state === null) return null;
  const { watched } = state;
  switch (message.type) {
    case "workspaces":
      return { ...state, workspaces: message.workspaces };
    case "usage":
      return { ...state, usage: message.usage };
    case "pullRequests":
      return { ...state, pullRequests: message.pullRequests };
    case "repository": {
      const { repository } = message;
      const repositories = new Map(state.repositories);
      if (repository.checkouts.length === 0) repositories.delete(repository.id);
      else repositories.set(repository.id, repository);
      return { ...state, repositories };
    }
    case "session": {
      const { session } = message;
      return {
        ...state,
        sessions: new Map(state.sessions).set(session.id, session),
        watched:
          watched?.id === session.id ? { ...watched, ...session } : watched,
      };
    }
    case "sessions.deleted": {
      const sessions = new Map(state.sessions);
      for (const id of message.sessions) sessions.delete(id);
      return {
        ...state,
        sessions,
        watched: watched && sessions.has(watched.id) ? watched : null,
      };
    }
    case "session.reset": {
      const { session } = message;
      if (session.id !== watching) return state;
      const joined = watched?.id === session.id && join(watched, session);
      return joined
        ? { ...state, watched: joined }
        : { ...state, watched: session, resets: state.resets + 1 };
    }
    case "session.earlier":
      return watched?.id === message.session
        ? {
            ...state,
            watched: {
              ...watched,
              entries: [...message.entries, ...watched.entries],
              outputs: new Map([...message.outputs, ...watched.outputs]),
            },
          }
        : state;
    case "session.approvals":
      return watched?.id === message.session
        ? { ...state, watched: { ...watched, approvals: message.approvals } }
        : state;
    case "session.processes":
      return watched?.id === message.session
        ? { ...state, watched: { ...watched, processes: message.processes } }
        : state;
    case "session.waiting":
      return watched?.id === message.session
        ? { ...state, watched: { ...watched, waiting: message.waiting } }
        : state;
    case "session.output": {
      if (watched?.id !== message.session) return state;
      const outputs = new Map(watched.outputs).set(message.key, message.output);
      return { ...state, watched: { ...watched, outputs } };
    }
    case "transcript": {
      if (watched?.id !== message.session) return state;
      const { change } = message;
      const entries = applyChange(watched.entries, change);
      if (entries === watched.entries) return state;
      // The item arrives before the next waiting list. Move it in one render.
      const prompt = change.type === "set" ? change.entry.prompt : undefined;
      const waiting =
        prompt === undefined
          ? watched.waiting
          : watched.waiting.filter(({ id }) => id !== prompt);
      return { ...state, watched: { ...watched, entries, waiting } };
    }
  }
}
