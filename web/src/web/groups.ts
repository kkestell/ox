// How the sidebar lays out sessions: grouped by workspace. No DOM here.

import type { Picks } from "./offer";
import type {
  AgentId,
  SessionId,
  SessionPhase,
  SessionSummary,
} from "./session";
import { blank } from "./unsent";
import type { ApprovalMode, Workspace } from "../shared/oxd";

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
  /**
   * Set while a command for it is in flight: adding the workspace it chose,
   * or starting its session. It cannot change or be sent meanwhile, so what
   * is sent is what the user sees.
   */
  pending: false | "moving" | "starting";
};

type Sessions = ReadonlyMap<SessionId, SessionSummary>;

/** A session as the sidebar lists it, with its children beneath it. */
export type SessionNode = {
  session: SessionSummary;
  /** Oldest first, archived or not. */
  children: SessionNode[];
};

/** A workspace and what is in it. */
export type Group = {
  /** The workspace's absolute path. */
  path: string;
  /** What the user calls it, or its path where another goes by the same name. */
  name: string;
  /** The families whose eldest is not archived, newest first. */
  sessions: SessionNode[];
  /** Those whose eldest is, newest first. */
  archived: SessionNode[];
  /** Newest first. */
  drafts: Draft[];
};

/** The name of the folder at `path`. */
export function folderName(path: string) {
  return path.split("/").findLast((part) => part !== "") ?? "/";
}

/** What the user calls a workspace: the name they gave it, or its folder's. */
export function workspaceName({ path, name }: Workspace) {
  return name ?? folderName(path);
}

/** Where a session works: its family's workspace, and its folder if that is another. */
export function placeName(
  session: SessionSummary,
  listed: Sessions,
  workspaces: readonly Workspace[],
) {
  let top = session;
  for (;;) {
    const parent = top.parent === null ? undefined : listed.get(top.parent);
    if (parent === undefined) break;
    top = parent;
  }
  const home = workspaces.find(({ path }) => path === top.origin);
  const name = home ? workspaceName(home) : folderName(top.origin);
  return session.cwd === top.origin
    ? name
    : `${name} · ${folderName(session.cwd)}`;
}

/**
 * One group per workspace, by name and then path. A session lists beneath
 * its parent, wherever it works, and one without a parent where it started.
 * `drafts` are oldest first, and each lists once it has something in it.
 */
export function groups(
  workspaces: readonly Workspace[],
  sessions: Iterable<SessionSummary>,
  drafts: Iterable<Draft>,
): Group[] {
  const byParent = Map.groupBy(sessions, ({ parent }) => parent);
  const family = (session: SessionSummary): SessionNode => ({
    session,
    children: (byParent.get(session.id) ?? [])
      .toSorted((a, b) => a.updatedAt - b.updatedAt)
      .map(family),
  });
  const tops = Map.groupBy(
    (byParent.get(null) ?? [])
      .toSorted((a, b) => b.updatedAt - a.updatedAt)
      .map(family),
    ({ session }) => session.origin,
  );
  const composed = Map.groupBy(
    [...drafts].filter((draft) => !blank(draft)),
    ({ cwd }) => cwd,
  );
  const named = Map.groupBy(workspaces, workspaceName);
  return workspaces
    .map((workspace): Group => {
      const { path } = workspace;
      const name = workspaceName(workspace);
      const families = tops.get(path) ?? [];
      return {
        path,
        name: named.get(name)?.length === 1 ? name : path,
        sessions: families.filter(({ session }) => !session.archived),
        archived: families.filter(({ session }) => session.archived),
        drafts: composed.get(path)?.toReversed() ?? [],
      };
    })
    .sort(
      (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
    );
}

/** A part of the session list, which the sidebar shows one at a time. */
export type Section = "active" | "workspaces" | "archived";

/** A group as a section shows it. */
export type ShownGroup = {
  /** Names it among those the user closed, who closes an archived one apart. */
  key: string;
  group: Group;
  drafts: readonly Draft[];
  sessions: readonly SessionNode[];
};

/**
 * The groups `section` shows. Active leaves out the workspaces with nothing
 * active in them, and Archived those with nothing archived.
 */
export function shownGroups(
  groups: readonly Group[],
  section: Section,
): ShownGroup[] {
  const shown = groups.map((group): ShownGroup => {
    const { path: key, drafts, sessions, archived } = group;
    switch (section) {
      case "active":
        return { key, group, drafts, sessions: activeSessions(sessions) };
      case "workspaces":
        return { key, group, drafts, sessions: currentSessions(sessions) };
      case "archived":
        return {
          key: `archived:${key}`,
          group,
          drafts: [],
          sessions: archived,
        };
    }
  });
  return section === "workspaces"
    ? shown
    : shown.filter(
        ({ drafts, sessions }) => drafts.length > 0 || sessions.length > 0,
      );
}

/**
 * Whether a session, or one beneath it, is neither parked nor archived. One
 * with a job can still act, so it doesn't count as parked.
 */
function active({ session, children }: SessionNode): boolean {
  const parked =
    session.phase === "stored" &&
    session.processStarts.length === 0 &&
    session.jobs.length === 0 &&
    !session.asking;
  return (!parked && !session.archived) || children.some(active);
}

/** Whether a session runs or waits on the user. */
export function isWorking({ asking, phase }: SessionSummary) {
  return asking || phase === "opening" || phase === "running";
}

/** Whether session `id` or a child of its works, which keeps oxd from archiving or deleting it. */
export function familyWorks(sessions: Sessions, id: SessionId) {
  return sessions
    .values()
    .some(
      (session) =>
        (session.id === id || session.parent === id) && isWorking(session),
    );
}

/** Whether the parent of session `id` is archived, which keeps oxd from unarchiving it. */
export function parentArchived(sessions: Sessions, id: SessionId) {
  const parent = sessions.get(id)?.parent;
  return parent != null && sessions.get(parent)?.archived === true;
}

/**
 * Whether a session, or one beneath it, is unread, or is not archived and
 * runs or waits on the user.
 */
function needsAttention({ session, children }: SessionNode): boolean {
  return (
    session.unread !== null ||
    (isWorking(session) && !session.archived) ||
    children.some(needsAttention)
  );
}

/** Every family, each without the archived children that need no attention. */
function currentSessions(nodes: readonly SessionNode[]): SessionNode[] {
  return nodes.map(({ session, children }) => ({
    session,
    children: currentSessions(
      children.filter(
        (child) => !child.session.archived || needsAttention(child),
      ),
    ),
  }));
}

/** The active families, each with only the children that are or need attention. */
function activeSessions(nodes: readonly SessionNode[]): SessionNode[] {
  const shown = ({ session, children }: SessionNode): SessionNode => ({
    session,
    children: children
      .filter((child) => active(child) || needsAttention(child))
      .map(shown),
  });
  return nodes.filter(active).map(shown);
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
