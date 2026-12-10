import { nonblank } from "./composer.ts";
import type { Draft, Drafts } from "./drafts.ts";
import { type ListedSession, type Workspace, working } from "./protocol.ts";

export type Section = "active" | "workspaces" | "archived";
export type Collapsed = Readonly<Record<"workspaces" | "archived", ReadonlySet<string>>>;
export const noneCollapsed: Collapsed = { workspaces: new Set(), archived: new Set() };

const collapseSection = (section: Section) => (section === "archived" ? "archived" : "workspaces");

const toggled = (set: ReadonlySet<string>, key: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
};

export function toggleCollapsed(collapsed: Collapsed, section: Section, workspaceId: string): Collapsed {
  const key = collapseSection(section);
  return { ...collapsed, [key]: toggled(collapsed[key], workspaceId) };
}

// toggleFamily opens sessionId's family when it is closed and closes it when
// it is open.
export const toggleFamily = (openFamilies: ReadonlySet<string>, sessionId: string) => toggled(openFamilies, sessionId);

export function emptyText(section: Section): string {
  return { active: "No Active Sessions", workspaces: "No Workspaces", archived: "No Archived Sessions" }[section];
}

// SidebarRow is a session's row: its depth below its top-level session, and,
// when the section lists sessions beneath it, whether its family is open.
export type SidebarRow = { session: ListedSession; depth: number; family?: "open" | "closed" };

export type SidebarGroup = {
  id: string;
  name: string;
  drafts: readonly Draft[];
  rows: readonly SidebarRow[];
  collapsed: boolean;
  toggles: boolean;
};
export const workspaceName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path;
const finder = new Intl.Collator(undefined, { numeric: true });

export const sortedWorkspaces = (listing: readonly Workspace[]) =>
  listing.toSorted(
    (a, b) =>
      finder.compare(workspaceName(a.path), workspaceName(b.path)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
export function sidebarGroups(
  listing: readonly Workspace[],
  section: Section,
  collapsed: Collapsed,
  openFamilies: ReadonlySet<string>,
  drafts: Drafts = new Map(),
  selected?: string,
): SidebarGroup[] {
  const ordered = sortedWorkspaces(listing);
  const byWorkspace = Map.groupBy(
    section === "archived" ? [] : Array.from(drafts.values()).filter(nonblank).reverse(),
    (d) => d.form.workspace_id,
  );
  return ordered.flatMap(({ workspace_id, path, sessions }) => {
    const children = Map.groupBy(sessions, (s) => s.child?.parent_id);
    const kids = (s: ListedSession) => children.get(s.session_id) ?? [];
    // The viewed session stays listed in Active after it is read or parked,
    // until the user leaves it.
    const viewed = (s: ListedSession) => s.session_id === selected;
    const active = (s: ListedSession): boolean =>
      !s.archived && (s.state !== "parked" || s.unread !== undefined || viewed(s) || kids(s).some(active));
    const priority = (s: ListedSession): boolean =>
      !s.archived && (s.state === "running" || s.unread !== undefined || viewed(s) || kids(s).some(priority));
    const listed = (s: ListedSession) => (section === "active" ? kids(s).filter(active) : kids(s));
    const waiting = (s: ListedSession): boolean =>
      !s.archived && (s.state === "requires_action" || kids(s).some(waiting));
    // oxd lists oldest first. Partition in reverse listing order, not by timestamp.
    const pinned: ListedSession[] = [];
    const others: ListedSession[] = [];
    for (let i = sessions.length - 1; i >= 0; i--) {
      const s = sessions[i];
      if (s.child || !!s.archived !== (section === "archived")) continue;
      if (section === "active" && !s.pinned && !active(s)) continue;
      (s.pinned ? pinned : others).push(s);
    }
    const local = byWorkspace.get(workspace_id) ?? [];
    const toggles = pinned.length + others.length + local.length > 0;
    if (section !== "workspaces" && !toggles) return [];
    const closed = collapsed[collapseSection(section)].has(workspace_id);
    const rows: SidebarRow[] = [];
    const add = (session: ListedSession, depth: number) => {
      const beneath = listed(session);
      if (!beneath.length) {
        rows.push({ session, depth });
        return;
      }
      const open = openFamilies.has(session.session_id);
      rows.push({ session, depth, family: open ? "open" : "closed" });
      for (const child of beneath) {
        if (closed ? priority(child) : open || waiting(child) || (section === "active" && priority(child))) {
          add(child, depth + 1);
        }
      }
    };
    for (const s of pinned.concat(others)) {
      if (!closed || (section === "active" && priority(s))) add(s, 0);
    }
    return [
      {
        id: workspace_id,
        name: workspaceName(path),
        drafts: closed ? [] : local,
        rows,
        collapsed: closed,
        toggles,
      },
    ];
  });
}

export type SessionAction = "pin" | "unpin" | "rename" | "archive" | "unarchive" | "delete" | "resume";
export type SessionMenuItem = { action: SessionAction; disabled?: boolean };

export function canUnarchive(listing: readonly Workspace[], session: ListedSession): boolean {
  return !listing.some(({ sessions }) => sessions.some((s) => s.session_id === session.child?.parent_id && s.archived));
}

// Menu rules count the whole family, including archived and hidden rows.
export function sessionMenu(listing: readonly Workspace[], id: string) {
  for (const { sessions } of listing) {
    const session = sessions.find((s) => s.session_id === id);
    if (!session) continue;
    const children = Map.groupBy(sessions, (s) => s.child?.parent_id);
    const busy = (s: ListedSession): boolean => working(s.state) || !!children.get(s.session_id)?.some(busy);
    const items: SessionMenuItem[] = [];
    if (!session.child) items.push({ action: session.pinned ? "unpin" : "pin" }, { action: "rename" });
    if (session.archived) {
      items.push({ action: "unarchive", disabled: !canUnarchive(listing, session) });
    } else {
      if (session.paused) items.push({ action: "resume" });
      items.push({ action: "archive", disabled: busy(session) });
    }
    items.push({ action: "delete" });
    return { session, items };
  }
  return undefined;
}

// workspaceMenu is id's workspace and whether its menu's Remove Workspace… is
// enabled: only for a workspace with no sessions, archived ones included. It is
// absent while the listing does not hold id.
export function workspaceMenu(listing: readonly Workspace[], id: string) {
  const workspace = listing.find((w) => w.workspace_id === id);
  return workspace && { workspace, removable: !workspace.sessions.length };
}

// SessionMark is what a session's row shows at its trailing edge.
export type SessionMark = "waiting" | "running" | "unread" | "background" | "age";

// sessionMark is the first that applies of waiting, running, unread,
// background, and age. An archived session shows only unread or age, and a
// parked one reads as idle.
export function sessionMark(session: ListedSession): SessionMark {
  const unread = session.unread !== undefined;
  if (session.archived) return unread ? "unread" : "age";
  if (session.state === "requires_action") return "waiting";
  if (session.state === "running") return "running";
  if (unread) return "unread";
  return session.state === "background" ? "background" : "age";
}

// TitleEmphasis is how a row's title stands out: bold, or bold with a shimmer.
export type TitleEmphasis = "bold" | "shimmer";

// titleEmphasis shimmers a title whose mark is waiting or unread, and bolds a
// pinned session's.
export function titleEmphasis(session: ListedSession): TitleEmphasis | undefined {
  const mark = sessionMark(session);
  if (mark === "waiting" || mark === "unread") return "shimmer";
  return session.pinned ? "bold" : undefined;
}

// shortAge is the time from createdAt, an RFC 3339 time, to now, in
// milliseconds, in its largest whole unit: "now" under a minute, then "Nm",
// "Nh", "Nd", "Nw", and "Ny".
export function shortAge(createdAt: string, now: number): string {
  const minutes = Math.trunc((now - Date.parse(createdAt)) / 60_000);
  const hours = Math.trunc(minutes / 60);
  const days = Math.trunc(hours / 24);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (hours < 24) return `${hours}h`;
  if (days < 7) return `${days}d`;
  if (days < 365) return `${Math.trunc(days / 7)}w`;
  return `${Math.trunc(days / 365)}y`;
}
