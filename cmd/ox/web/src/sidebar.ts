import type { ListedSession, Workspace } from "./protocol.ts";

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

export type SidebarGroup = { id: string; name: string; rows: readonly SidebarRow[]; collapsed: boolean };
export const workspaceName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path;
const finder = new Intl.Collator(undefined, { numeric: true });

export function sidebarGroups(
  listing: readonly Workspace[],
  section: Section,
  collapsed: Collapsed,
  openFamilies: ReadonlySet<string>,
): SidebarGroup[] {
  const ordered = listing.toSorted(
    (a, b) =>
      finder.compare(workspaceName(a.path), workspaceName(b.path)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return ordered.flatMap(({ workspace_id, path, sessions }) => {
    const children = Map.groupBy(sessions, (s) => s.child?.parent_id);
    const kids = (s: ListedSession) => children.get(s.session_id) ?? [];
    const live = (s: ListedSession): boolean => (!s.archived && s.state !== "parked") || kids(s).some(live);
    const listed = (s: ListedSession) => (section === "active" ? kids(s).filter(live) : kids(s));
    const waiting = (s: ListedSession): boolean =>
      !s.archived && (s.state === "requires_action" || kids(s).some(waiting));
    // oxd lists oldest first. Partition in reverse listing order, not by timestamp.
    const pinned: ListedSession[] = [];
    const others: ListedSession[] = [];
    for (let i = sessions.length - 1; i >= 0; i--) {
      const s = sessions[i];
      if (s.child || !!s.archived !== (section === "archived")) continue;
      if (section === "active" && !s.pinned && !live(s)) continue;
      (s.pinned ? pinned : others).push(s);
    }
    if (section !== "workspaces" && !pinned.length && !others.length) return [];
    const rows: SidebarRow[] = [];
    const add = (session: ListedSession, depth: number) => {
      const beneath = listed(session);
      if (!beneath.length) {
        rows.push({ session, depth });
        return;
      }
      const open = openFamilies.has(session.session_id);
      rows.push({ session, depth, family: open ? "open" : "closed" });
      for (const child of beneath) if (open || waiting(child)) add(child, depth + 1);
    };
    for (const s of pinned.concat(others)) add(s, 0);
    return [
      {
        id: workspace_id,
        name: workspaceName(path),
        rows,
        collapsed: collapsed[collapseSection(section)].has(workspace_id),
      },
    ];
  });
}
