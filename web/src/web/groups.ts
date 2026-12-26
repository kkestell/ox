// How the sidebar lays out sessions: grouped by workspace. No DOM here.

import type { Picks } from "./offer";
import type {
  AgentId,
  SessionId,
  SessionPhase,
  SessionSummary,
} from "./session";
import type { ApprovalMode } from "../shared/urd";

/** A session this browser is composing, not yet started. */
export type Draft = {
  id: string;
  /** The workspace it will start in. */
  cwd: string;
  /** The agent it will start on. */
  agent: AgentId;
  /**
   * What the session will start on, once its agent says what it offers. Until
   * then, what the user last saw picked, if anything.
   */
  picks: Picks;
  text: string;
  images: readonly File[];
  /** The approval mode the session will start in. */
  mode: ApprovalMode;
  /** Whether the user picked its agent, a model, an effort, or its mode. */
  customized: boolean;
  /**
   * Set while a command for it is in flight: adding the workspace it chose,
   * or starting its session. It cannot change or be sent meanwhile, so what
   * is sent is what the user sees.
   */
  pending: false | "moving" | "starting";
};

/** A session as the sidebar lists it, with its children beneath it. */
export type SessionNode = {
  session: SessionSummary;
  /** Newest first. */
  children: SessionNode[];
};

export type Group = {
  /** The workspace's absolute path. */
  path: string;
  /** Its folder's name, or its path where another group has that name. */
  name: string;
  /** The families of sessions that are not archived, newest first. */
  sessions: SessionNode[];
  /** The archived families, newest first. */
  archived: SessionNode[];
  drafts: Draft[];
};

/** The name of the folder at `path`. */
export function folderName(path: string) {
  return path.split("/").findLast((part) => part !== "") ?? "/";
}

function newestFirst(a: SessionSummary, b: SessionSummary) {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

/**
 * The workspace a session lists in: where its eldest listed ancestor started.
 * A child is created after its parent, so the chain ends.
 */
export function homeOf(
  session: SessionSummary,
  listed: ReadonlyMap<SessionId, SessionSummary>,
) {
  let top = session;
  for (;;) {
    const parent = top.parent === null ? undefined : listed.get(top.parent);
    if (parent === undefined) return top.origin;
    top = parent;
  }
}

/** Where a session works: its workspace, and its folder if that is another. */
export function placeName(
  session: SessionSummary,
  listed: ReadonlyMap<SessionId, SessionSummary>,
) {
  const home = homeOf(session, listed);
  const names = session.cwd === home ? [home] : [home, session.cwd];
  return names.map(folderName).join(" · ");
}

/**
 * One group per added workspace and per other directory a session started in
 * or a draft is in, ordered by name and then path. A child lists beneath its parent,
 * in its parent's group, while both are archived or neither is; otherwise
 * it heads a family of its own, in the group of its parent's family.
 */
export function groups(
  workspaces: readonly string[],
  sessions: Iterable<SessionSummary>,
  drafts: Iterable<Draft>,
): Group[] {
  const byPath = new Map<string, Group>();
  const group = (path: string) => {
    let found = byPath.get(path);
    if (found === undefined) {
      found = {
        path,
        name: folderName(path),
        sessions: [],
        archived: [],
        drafts: [],
      };
      byPath.set(path, found);
    }
    return found;
  };
  for (const path of workspaces) group(path);
  const listed = new Map([...sessions].map((session) => [session.id, session]));
  const parentOf = (session: SessionSummary) =>
    session.parent === null ? undefined : listed.get(session.parent);
  /** The parent the session lists beneath, if it lists beneath one. */
  const above = (session: SessionSummary) => {
    const parent = parentOf(session);
    return parent?.archived === session.archived ? parent : undefined;
  };
  const children = Map.groupBy(
    [...listed.values()].filter((session) => above(session) !== undefined),
    (session) => above(session)?.id ?? "",
  );
  const family = (session: SessionSummary): SessionNode => ({
    session,
    children: (children.get(session.id) ?? []).sort(newestFirst).map(family),
  });
  const heads = [...listed.values()]
    .filter((session) => above(session) === undefined)
    .sort(newestFirst);
  for (const head of heads) {
    const into = group(homeOf(head, listed));
    (head.archived ? into.archived : into.sessions).push(family(head));
  }
  for (const draft of drafts) group(draft.cwd).drafts.push(draft);
  const all = [...byPath.values()];
  const counts = Map.groupBy(all, (each) => each.name);
  for (const each of all) {
    if ((counts.get(each.name)?.length ?? 0) > 1) each.name = each.path;
  }
  return all.sort(
    (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
  );
}

/**
 * A session's title: a child's label, the agent's title, or what to call it
 * until the agent gives one.
 */
export function sessionTitle(session: Pick<SessionSummary, "title" | "label">) {
  return session.label ?? session.title ?? "Untitled Session";
}

/** A draft's title: its first line, once it has one. */
export function draftTitle(draft: Draft) {
  return draft.text.trim().split("\n")[0]?.trim() || "New Session";
}

/** What a session row's status dot says. */
export const phaseLabels: Record<SessionPhase, string> = {
  stored: "Parked",
  opening: "Opening",
  ready: "Open",
  running: "Running",
  closing: "Parking",
};
