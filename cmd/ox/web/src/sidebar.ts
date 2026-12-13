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

// toggleFamily closes sessionId's family when it is open and opens it when
// it is closed.
export const toggleFamily = (closedFamilies: ReadonlySet<string>, sessionId: string) =>
  toggled(closedFamilies, sessionId);

export function emptyText(section: Section): string {
  return { workspaces: "No Workspaces", archived: "No Archived Sessions" }[section];
}

// SidebarRow is a session's row. guides holds one entry per level above it,
// so its length is the row's depth below its top-level session: whether that
// level's guide runs on below the row to a later row. The last entry says
// whether a later sibling follows. stem is set when the row's own children
// follow it. family, when the section lists sessions beneath the row, says
// whether its family is open.
export type SidebarRow = {
  session: ListedSession;
  guides: readonly boolean[];
  stem: boolean;
  family?: "open" | "closed";
};

export type SidebarGroup = {
  id: string;
  name: string;
  drafts: readonly Draft[];
  rows: readonly SidebarRow[];
  collapsed: boolean;
  toggles: boolean;
};
export const folderName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path;
export const workspaceName = ({ path, name }: Pick<Workspace, "path" | "name">) => name ?? folderName(path);
const finder = new Intl.Collator(undefined, { numeric: true });

export const sortedWorkspaces = (listing: readonly Workspace[]) =>
  listing.toSorted(
    (a, b) => finder.compare(workspaceName(a), workspaceName(b)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
export function sidebarGroups(
  listing: readonly Workspace[],
  section: Section,
  collapsed: Collapsed,
  closedFamilies: ReadonlySet<string>,
  drafts: Drafts = new Map(),
): SidebarGroup[] {
  const ordered = sortedWorkspaces(listing);
  const byWorkspace = Map.groupBy(
    section === "archived" ? [] : Array.from(drafts.values()).filter(nonblank).reverse(),
    (d) => d.form.workspace_id,
  );
  return ordered.flatMap((workspace) => {
    const { workspace_id, sessions } = workspace;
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
    const shown: { session: ListedSession; depth: number; family?: "open" | "closed" }[] = [];
    // A closed family still shows its unread, waiting, and running sessions
    // and the paths to them.
    const showsThrough = (session: ListedSession): boolean =>
      session.unread !== undefined ||
      (!session.archived && (session.state === "requires_action" || session.state === "running")) ||
      !!children.get(session.session_id)?.some(showsThrough);
    const add = (session: ListedSession, depth: number) => {
      const beneath = children.get(session.session_id);
      const open = !closedFamilies.has(session.session_id);
      shown.push({ session, depth, family: beneath ? (open ? "open" : "closed") : undefined });
      for (const child of beneath?.toReversed() ?? []) {
        if (open || showsThrough(child)) add(child, depth + 1);
      }
    };
    if (!closed) for (const root of roots) add(root, 0);
    // Walking up from the last row, runs[level] is whether a row one level
    // deeper lies below with no shallower row between.
    const runs: boolean[] = [];
    const rows: SidebarRow[] = [];
    for (let i = shown.length - 1; i >= 0; i--) {
      const { session, depth, family } = shown[i];
      const guides = Array.from({ length: depth }, (_, level) => !!runs[level]);
      rows[i] = { session, guides, stem: shown[i + 1]?.depth === depth + 1, family };
      runs.length = depth;
      if (depth > 0) runs[depth - 1] = true;
    }
    return [
      {
        id: workspace_id,
        name: workspaceName(workspace),
        drafts: closed ? [] : local,
        rows,
        collapsed: closed,
        toggles,
      },
    ];
  });
}

// SidebarLayout is what the user has opened and closed in the sidebar.
export type SidebarLayout = { collapsed: Collapsed; closedFamilies: ReadonlySet<string> };
export type Motion = "opening" | "closing";

// SidebarRun is a stretch of a group's rows, which a family is opening or
// closing when motion is set.
export type SidebarRun = { motion?: Motion; rows: SidebarRow[] };
// RunGroup is a group with its rows in runs. motion is set while the group's
// whole list opens or closes.
export type RunGroup = SidebarGroup & { runs: SidebarRun[]; motion?: Motion };

// sidebarRuns lays out the groups while the layout changes from `from` to
// `to`. It lists the rows of workspaces and families open in either: a
// workspace that expands or collapses opens or closes its whole list, and
// elsewhere rows only `to` shows open and rows only `from` shows close. The
// headings and chevrons show `to`. moving is set when something opens or
// closes.
export function sidebarRuns(
  listing: readonly Workspace[],
  section: Section,
  from: SidebarLayout,
  to: SidebarLayout,
  drafts?: Drafts,
): { groups: RunGroup[]; moving: boolean } {
  const groups = ({ collapsed, closedFamilies }: SidebarLayout) =>
    sidebarGroups(listing, section, collapsed, closedFamilies, drafts);
  const ids = (shown: SidebarGroup[]) => new Set(shown.flatMap((g) => g.rows.map((r) => r.session.session_id)));
  const before = groups(from);
  const after = groups(to);
  const shownBefore = ids(before);
  const shownAfter = ids(after);
  const wasCollapsed = new Map(before.map((g) => [g.id, g.collapsed]));
  const target = new Map(after.map((g) => [g.id, g]));
  const families = new Map(after.flatMap((g) => g.rows.map((r) => [r.session.session_id, r.family])));
  const either = {
    collapsed: { ...to.collapsed, [section]: from.collapsed[section].intersection(to.collapsed[section]) },
    closedFamilies: from.closedFamilies.intersection(to.closedFamilies),
  };
  let moving = false;
  const laidOut = groups(either).map((group): RunGroup => {
    const collapsed = target.get(group.id)?.collapsed ?? group.collapsed;
    const rows = group.rows.map((row) => ({ ...row, family: families.get(row.session.session_id) ?? row.family }));
    const listed = rows.length + group.drafts.length > 0;
    const motion = !listed || collapsed === wasCollapsed.get(group.id) ? undefined : collapsed ? "closing" : "opening";
    if (motion) {
      moving = true;
      return { ...group, collapsed, rows, runs: [{ rows }], motion };
    }
    const runs: SidebarRun[] = [];
    for (const row of rows) {
      const id = row.session.session_id;
      const motion = !shownBefore.has(id) ? "opening" : !shownAfter.has(id) ? "closing" : undefined;
      if (motion) moving = true;
      const last = runs.at(-1);
      if (last && last.motion === motion) last.rows.push(row);
      else runs.push({ motion, rows: [row] });
    }
    return { ...group, collapsed, rows, runs };
  });
  return { groups: laidOut, moving };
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
    const busy = (s: ListedSession): boolean =>
      working(s.state) || !!s.pending || !!children.get(s.session_id)?.some(busy);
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

// SessionStatus is what a session row's status dot shows.
export type SessionStatus = "waiting" | "running" | "unread" | "background" | "idle" | "archived";

// sessionStatus is the first that applies of waiting, running, unread,
// background, and idle. An archived session is only unread or archived, and a
// parked one is idle.
export function sessionStatus(session: ListedSession): SessionStatus {
  const unread = session.unread !== undefined;
  if (session.archived) return unread ? "unread" : "archived";
  if (session.state === "requires_action") return "waiting";
  if (session.state === "running") return "running";
  if (unread) return "unread";
  return session.state === "background" ? "background" : "idle";
}

// titleEmphasis bolds pinned sessions and shimmers running ones.
export function titleEmphasis(session: ListedSession) {
  return { bold: !!session.pinned, shimmer: sessionStatus(session) === "running" };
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
