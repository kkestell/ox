import { nonblank } from "./composer.ts";
import type { Draft, Drafts } from "./drafts.ts";
import { type ListedSession, type Workspace, working } from "./protocol.ts";

export type Section = "workspaces" | "archived";
export type Collapsed = Readonly<Record<Section, ReadonlySet<string>>>;
export const noneCollapsed: Collapsed = { workspaces: new Set(), archived: new Set() };

const toggled = (set: ReadonlySet<string>, key: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
};

export function toggleCollapsed(collapsed: Collapsed, section: Section, workspaceId: string): Collapsed {
  return { ...collapsed, [section]: toggled(collapsed[section], workspaceId) };
}

// toggleFamily opens sessionId's family when it is closed and closes it when
// it is open.
export const toggleFamily = (openFamilies: ReadonlySet<string>, sessionId: string) => toggled(openFamilies, sessionId);

export function emptyText(section: Section): string {
  return { workspaces: "No Workspaces", archived: "No Archived Sessions" }[section];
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
): SidebarGroup[] {
  const ordered = sortedWorkspaces(listing);
  const byWorkspace = Map.groupBy(
    section === "archived" ? [] : Array.from(drafts.values()).filter(nonblank).reverse(),
    (d) => d.form.workspace_id,
  );
  return ordered.flatMap(({ workspace_id, path, sessions }) => {
    const children = Map.groupBy(sessions, (s) => s.child?.parent_id);
    const recency = (a: ListedSession, b: ListedSession) =>
      section === "workspaces" ? (b.sidebar_recency ?? 0) - (a.sidebar_recency ?? 0) : 0;
    // oxd lists oldest first. Keep roots newest first on recency ties and children newest first.
    const roots = (children.get(undefined) ?? []).filter((s) => !!s.archived === (section === "archived")).reverse();
    roots.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || recency(a, b));
    const local = byWorkspace.get(workspace_id) ?? [];
    const toggles = roots.length + local.length > 0;
    if (section !== "workspaces" && !toggles) return [];
    const closed = collapsed[section].has(workspace_id);
    const rows: SidebarRow[] = [];
    const needsAttention = (session: ListedSession): boolean =>
      session.unread !== undefined ||
      (!session.archived && session.state === "requires_action") ||
      !!children.get(session.session_id)?.some(needsAttention);
    const add = (session: ListedSession, depth: number) => {
      const beneath = children.get(session.session_id);
      const open = openFamilies.has(session.session_id);
      rows.push({ session, depth, family: beneath ? (open ? "open" : "closed") : undefined });
      for (const child of beneath?.toReversed() ?? []) {
        if (open || needsAttention(child)) add(child, depth + 1);
      }
    };
    if (!closed) for (const root of roots) add(root, 0);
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

// headerMenu is the open session's header menu: its sidebar menu without Pin,
// Unpin, and Resume.
export function headerMenu(listing: readonly Workspace[], id: string) {
  const menu = sessionMenu(listing, id);
  return (
    menu && {
      session: menu.session,
      items: menu.items.filter(({ action }) => action !== "pin" && action !== "unpin" && action !== "resume"),
    }
  );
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

// titleEmphasis bolds pinned sessions and shimmers only while the spinner runs.
export function titleEmphasis(session: ListedSession) {
  return { bold: !!session.pinned, shimmer: sessionMark(session) === "running" };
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
