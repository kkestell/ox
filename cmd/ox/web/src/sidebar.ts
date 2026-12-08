import type { ListedSession, Workspace } from "./protocol.ts";

export type Section = "active" | "workspaces" | "archived";
export type Collapsed = Readonly<Record<"workspaces" | "archived", ReadonlySet<string>>>;
export const noneCollapsed: Collapsed = { workspaces: new Set(), archived: new Set() };

const collapseSection = (section: Section) => (section === "archived" ? "archived" : "workspaces");

export function toggleCollapsed(collapsed: Collapsed, section: Section, workspaceId: string): Collapsed {
  const key = collapseSection(section);
  const next = new Set(collapsed[key]);
  if (!next.delete(workspaceId)) next.add(workspaceId);
  return { ...collapsed, [key]: next };
}

export function emptyText(section: Section): string {
  return { active: "No Active Sessions", workspaces: "No Workspaces", archived: "No Archived Sessions" }[section];
}

export type SidebarGroup = { id: string; name: string; sessions: readonly ListedSession[]; collapsed: boolean };
export const workspaceName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path;
const finder = new Intl.Collator(undefined, { numeric: true });

export function sidebarGroups(listing: readonly Workspace[], section: Section, collapsed: Collapsed): SidebarGroup[] {
  const ordered = listing.toSorted(
    (a, b) =>
      finder.compare(workspaceName(a.path), workspaceName(b.path)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return ordered.flatMap(({ workspace_id, path, sessions }) => {
    const children = section === "active" ? Map.groupBy(sessions, (s) => s.child?.parent_id) : undefined;
    const live = (s: ListedSession): boolean =>
      (!s.archived && s.state !== "parked") || !!children?.get(s.session_id)?.some(live);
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
    return [
      {
        id: workspace_id,
        name: workspaceName(path),
        sessions: pinned.concat(others),
        collapsed: collapsed[collapseSection(section)].has(workspace_id),
      },
    ];
  });
}
