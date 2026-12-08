// sidebarModel.ts decides what the session sidebar lists and how each row reads,
// as OxKit's Sidebar.swift does for Ox.app: its three sections, the order of
// workspaces, drafts, and sessions, which families show, each session's
// trailing mark, and the rows Previous and Next Session step through.
import type { SessionState } from "./protocol";

// SidebarSession is what the sidebar reads of a session, with the requests in
// flight applied.
export type SidebarSession = {
  id: string;
  parentId?: string;
  state: SessionState;
  archived: boolean;
  pinned: boolean;
};

export type SidebarWorkspace = { id: string; path: string };

// Listing is each workspace and its sessions, in oxd's order.
export type Listing = { workspace: SidebarWorkspace; sessions: SidebarSession[] }[];

// ListedDraft is a new-session draft the sidebar lists.
export type ListedDraft = { id: string; workspaceId: string };

// directoryName is the name of a directory, as a workspace is named.
export const directoryName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path;

const finder = new Intl.Collator(undefined, { numeric: true });

// byName orders workspaces by name, as Finder does, and by path among
// workspaces with the same name.
export function byName<T extends { workspace: SidebarWorkspace }>(entries: readonly T[]): T[] {
  return entries.toSorted(
    (a, b) =>
      finder.compare(directoryName(a.workspace.path), directoryName(b.workspace.path)) ||
      (a.workspace.path < b.workspace.path ? -1 : a.workspace.path > b.workspace.path ? 1 : 0),
  );
}

// SessionNode is a session the sidebar shows and its children beneath it,
// oldest first.
export type SessionNode = { session: SidebarSession; children: SessionNode[] };

// waitsOnUser is whether a session asks the user a question or for an
// approval.
const waitsOnUser = (session: SidebarSession) => !session.archived && session.state === "requires_action";

// isActive is whether the session or any session beneath it is neither parked
// nor archived.
export const isActive = (node: SessionNode): boolean =>
  (node.session.state !== "parked" && !node.session.archived) || node.children.some(isActive);

// isWaiting is whether the session or any session beneath it waits on the
// user.
export const isWaiting = (node: SessionNode): boolean => waitsOnUser(node.session) || node.children.some(isWaiting);

// WorkspaceSessions is a workspace and what is listed under it: its drafts,
// newest first, and its top-level sessions.
export type WorkspaceSessions = { workspace: SidebarWorkspace; drafts: string[]; sessions: SessionNode[] };

// SessionGroups is what the sidebar lists, each top-level session with its
// children beneath it: each workspace's sessions that are not archived, and
// the archived ones of each workspace that has any.
export type SessionGroups = { workspaces: WorkspaceSessions[]; archived: WorkspaceSessions[] };

// sessionGroups groups the listing's sessions. Each workspace lists its drafts
// first, newest first, then its pinned top-level sessions and then the
// others, each newest first, and its archived ones newest first. A session's
// children follow it, archived or not. drafts are the listed drafts, oldest
// first.
export function sessionGroups(listing: Listing, drafts: readonly ListedDraft[] = []): SessionGroups {
  const all = byName(listing).map(({ workspace, sessions }) => {
    const byParent = Map.groupBy(sessions, (session) => session.parentId ?? "");
    const node = (session: SidebarSession): SessionNode => ({
      session,
      children: (byParent.get(session.id) ?? []).map(node),
    });
    return { workspace, top: (byParent.get("") ?? []).toReversed().map(node) };
  });
  const newestDrafts = drafts.toReversed();
  return {
    workspaces: all.map(({ workspace, top }) => {
      const nodes = top.filter((n) => !n.session.archived);
      return {
        workspace,
        drafts: newestDrafts.filter((d) => d.workspaceId === workspace.id).map((d) => d.id),
        sessions: [...nodes.filter((n) => n.session.pinned), ...nodes.filter((n) => !n.session.pinned)],
      };
    }),
    archived: all
      .map(({ workspace, top }) => ({ workspace, drafts: [], sessions: top.filter((n) => n.session.archived) }))
      .filter((w) => w.sessions.length > 0),
  };
}

// SidebarSection is the part of the session list the sidebar shows, one at a
// time, in the order its control lists them.
export const sidebarSections = ["active", "workspaces", "archived"] as const;
export type SidebarSection = (typeof sidebarSections)[number];

export const sectionTitles: Record<SidebarSection, string> = {
  active: "Active",
  workspaces: "Workspaces",
  archived: "Archived",
};

// emptySectionText says why a section lists nothing.
export const emptySectionText: Record<SidebarSection, string> = {
  active: "No Active Sessions",
  workspaces: "No Workspaces",
  archived: "No Archived Sessions",
};

// SidebarGroup is the group a row shows in: a workspace within Workspaces and
// Active, or within Archived, which the user opens and closes apart.
export type SidebarGroup = `workspace:${string}` | `archived:${string}`;

export const workspaceGroup = (id: string): SidebarGroup => `workspace:${id}`;
export const archivedGroup = (id: string): SidebarGroup => `archived:${id}`;

// SidebarItem is what a row selects: a session, or a new-session draft.
export type SidebarItem = { kind: "session"; id: string } | { kind: "draft"; id: string };

// SidebarRow is a row in the sidebar: the group it shows in and the item it
// selects. key names it among every row the sidebar can show.
export type SidebarRow = { key: string; group: SidebarGroup; item: SidebarItem };

export const rowKey = (group: SidebarGroup, item: SidebarItem) => `${group} ${item.kind}:${item.id}`;

export const sessionRow = (group: SidebarGroup, id: string): SidebarRow => {
  const item = { kind: "session", id } as const;
  return { key: rowKey(group, item), group, item };
};

const draftRow = (group: SidebarGroup, id: string): SidebarRow => {
  const item = { kind: "draft", id } as const;
  return { key: rowKey(group, item), group, item };
};

// SidebarEntry is a session's row as the sidebar shows it: its depth below its
// top-level session, and whether it has sessions beneath it.
export type SidebarEntry = {
  key: string;
  row: SidebarRow;
  session: SidebarSession;
  hasChildren: boolean;
  depth: number;
  visible: boolean;
};

// familyEntries gives each row its visibility, as well as its order. Keeping
// concealed rows in the group lets CSS animate the disclosure without a
// second, transient listing. A closed family shows the waiting paths.
function familyEntries(
  nodes: readonly SessionNode[],
  group: SidebarGroup,
  open: ReadonlySet<string>,
  groupOpen: boolean,
): SidebarEntry[] {
  const entries: SidebarEntry[] = [];
  const add = (node: SessionNode, depth: number, visible: boolean) => {
    const row = sessionRow(group, node.session.id);
    entries.push({ key: row.key, row, session: node.session, hasChildren: node.children.length > 0, depth, visible });
    for (const child of node.children) add(child, depth + 1, visible && (open.has(row.key) || isWaiting(child)));
  };
  for (const node of nodes) add(node, 0, groupOpen);
  return entries;
}

export function sidebarEntries(nodes: readonly SessionNode[], group: SidebarGroup, open: ReadonlySet<string>) {
  return familyEntries(nodes, group, open, true).filter((entry) => entry.visible);
}

// activeSessions is the sessions Active lists: those that are pinned, neither
// parked nor archived, or above such a session.
export function activeSessions(nodes: readonly SessionNode[]): SessionNode[] {
  return nodes
    .filter((n) => isActive(n) || n.session.pinned)
    .map((n) => ({ session: n.session, children: activeSessions(n.children) }));
}

// ShownGroup is a workspace's group as a section shows it, with the drafts and
// sessions it lists while open.
export type ShownGroup = {
  group: SidebarGroup;
  workspace: SidebarWorkspace;
  drafts: string[];
  sessions: SessionNode[];
};

// shownGroups is the workspace groups section shows, from top to bottom.
// Workspaces and Active list each workspace's drafts. Active shows only the
// workspaces with a draft or a session it lists.
export function shownGroups(groups: SessionGroups, section: SidebarSection): ShownGroup[] {
  switch (section) {
    case "workspaces":
      return groups.workspaces.map((w) => ({ group: workspaceGroup(w.workspace.id), ...w }));
    case "active":
      return groups.workspaces
        .map((w) => ({ group: workspaceGroup(w.workspace.id), ...w, sessions: activeSessions(w.sessions) }))
        .filter((w) => w.drafts.length > 0 || w.sessions.length > 0);
    case "archived":
      return groups.archived.map((w) => ({ group: archivedGroup(w.workspace.id), ...w }));
  }
}

// GroupList is a shown group and the rows it lists: its drafts, and its
// sessions as sidebarEntries shows them, while the group is open.
export type GroupList = { shown: ShownGroup; open: boolean; drafts: SidebarRow[]; entries: SidebarEntry[] };

// groupLists is the groups section shows, each with the rows it lists.
// collapsed holds the groups the user closed, and open the keys of the rows
// whose families the user opened.
export function groupLists(
  groups: SessionGroups,
  section: SidebarSection,
  collapsed: ReadonlySet<SidebarGroup>,
  open: ReadonlySet<string> = new Set(),
): GroupList[] {
  return shownGroups(groups, section).map((shown) => {
    const groupOpen = !collapsed.has(shown.group);
    return {
      shown,
      open: groupOpen,
      drafts: shown.drafts.map((id) => draftRow(shown.group, id)),
      entries: familyEntries(shown.sessions, shown.group, open, groupOpen),
    };
  });
}

// listRows is a group's visible rows from top to bottom.
export const listRows = (list: GroupList): SidebarRow[] =>
  list.open ? [...list.drafts, ...list.entries.filter((e) => e.visible).map((e) => e.row)] : [];

// sidebarOrder is the rows the sidebar shows in section, from top to bottom.
export const sidebarOrder = (
  groups: SessionGroups,
  section: SidebarSection,
  collapsed: ReadonlySet<SidebarGroup>,
  open: ReadonlySet<string> = new Set(),
): SidebarRow[] => groupLists(groups, section, collapsed, open).flatMap(listRows);

const sameItem = (a: SidebarItem, b: SidebarItem) => a.kind === b.kind && a.id === b.id;

// selectedRow is the selection's row among rows: the one the user chose while
// it shows, otherwise the first that selects it.
export function selectedRow(
  rows: readonly SidebarRow[],
  selection: SidebarItem | undefined,
  chosen: SidebarGroup | undefined,
): SidebarRow | undefined {
  if (!selection) return undefined;
  const key = chosen && rowKey(chosen, selection);
  return rows.find((row) => row.key === key) ?? rows.find((row) => sameItem(row.item, selection));
}

// neighbors are the rows above and below selected among rows, or the last and
// first rows when selected is not among them.
export function neighbors(
  rows: readonly SidebarRow[],
  selected: SidebarRow | undefined,
): { previous?: SidebarRow; next?: SidebarRow } {
  const at = selected ? rows.findIndex((row) => row.key === selected.key) : -1;
  if (at < 0) return { previous: rows.at(-1), next: rows[0] };
  return { previous: rows[at - 1], next: rows[at + 1] };
}

// SessionMark is what a session's row shows at its trailing edge.
export type SessionMark = "waiting" | "running" | "unread" | "background" | "age";

// callsForUser is whether a mark calls for the user, which bolds and shimmers
// the row's title.
export const callsForUser = (mark: SessionMark) => mark === "waiting" || mark === "unread";

// sessionMark is a session's mark: waiting on the user, running, unread, with
// background work, or else its age. An archived session shows only whether it
// is unread.
export function sessionMark(session: Pick<SidebarSession, "state" | "archived">, unread: boolean): SessionMark {
  if (session.archived) return unread ? "unread" : "age";
  switch (session.state) {
    case "requires_action":
      return "waiting";
    case "running":
      return "running";
    default:
      if (unread) return "unread";
      return session.state === "background" ? "background" : "age";
  }
}

// sessionStatus is what assistive technology reads after a session's title:
// its state, and whether it is unread and pinned.
export function sessionStatus(session: Pick<SidebarSession, "state" | "archived" | "pinned">, unread: boolean) {
  const states: Record<SessionState, string> = {
    running: "Running",
    requires_action: "Waiting on you",
    background: "Idle, background work running",
    idle: "Idle",
    parked: "Idle",
  };
  const state = session.archived ? "Archived" : states[session.state];
  return state + (unread ? ", Unread" : "") + (session.pinned ? ", Pinned" : "");
}

// shortAge is the time from created to now, both in milliseconds, in its
// largest whole unit, as a session's row shows it: "now" under a minute, then
// minutes, hours, days, weeks, and years, such as "2m", "4h", and "2d".
export function shortAge(created: number, now: number): string {
  const minutes = Math.trunc((now - created) / 60_000);
  const hours = Math.trunc(minutes / 60);
  const days = Math.trunc(hours / 24);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${hours}h`;
  if (minutes < 7 * 24 * 60) return `${days}d`;
  if (minutes < 365 * 24 * 60) return `${Math.trunc(days / 7)}w`;
  return `${Math.trunc(days / 365)}y`;
}

// draftLabel is a draft's title in the sidebar: the first line of its prompt
// that holds more than whitespace.
export function draftLabel(text: string): string {
  const line = text
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .map((l) => l.trim())
    .find((l) => l !== "");
  return line ?? "New Session";
}
