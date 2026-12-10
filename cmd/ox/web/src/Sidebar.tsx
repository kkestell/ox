import {
  Archive,
  ChevronDown,
  ChevronRight,
  Clock,
  createLucideIcon,
  File,
  Folder,
  type LucideIcon,
  MessageSquare,
  Zap,
} from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import { type Drafts, draftTitle } from "./drafts.ts";
import { Menu, type MenuItem } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import type { ListedSession, Workspace } from "./protocol.ts";
import { Row } from "./Row.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import styles from "./Sidebar.module.css";
import { Spinner } from "./Spinner.ts";
import {
  type Collapsed,
  emptyText,
  type Section,
  type SessionAction,
  type SessionMark,
  type SessionMenuItem,
  type SidebarRow,
  sessionMark,
  sessionMenu,
  shortAge,
  sidebarGroups,
  titleEmphasis,
  workspaceMenu,
  workspaceName,
} from "./sidebar.ts";

const sections = [
  { value: "active", label: "Active", icon: Zap },
  { value: "workspaces", label: "Workspaces", icon: Folder },
  { value: "archived", label: "Archived", icon: Archive },
] as const;

export function SectionControl({ section, onChange }: { section: Section; onChange: (section: Section) => void }) {
  return <SegmentedControl label="Sections" options={sections} value={section} onChange={onChange} />;
}

// CircleAlertFilled is Lucide's CircleAlert as a filled disc with the
// exclamation cut out, so the row behind it shows through in every state.
const CircleAlertFilled = createLucideIcon("circle-alert-filled", [
  [
    "path",
    {
      d: "M12 1a11 11 0 1 0 0 22a11 11 0 1 0 0-22ZM12 7a1 1 0 0 0-1 1v4a1 1 0 0 0 2 0V8a1 1 0 0 0-1-1ZM12 15a1 1 0 1 0 0 2a1 1 0 1 0 0-2Z",
      fill: "currentColor",
      fillRule: "evenodd",
      stroke: "none",
      key: "disc",
    },
  ],
]);

const markIcons: Record<Exclude<SessionMark, "age">, { icon: LucideIcon; label: string; className: string }> = {
  waiting: { icon: CircleAlertFilled, label: "Waiting", className: styles.waiting },
  running: { icon: Spinner, label: "Running", className: styles.running },
  unread: { icon: MessageSquare, label: "Unread", className: styles.unread },
  background: { icon: Clock, label: "Background Work", className: styles.background },
};

// Mark is a session row's trailing mark: an icon for its state, or its age.
function Mark({ session, now }: { session: ListedSession; now: number }) {
  const mark = sessionMark(session);
  if (mark === "age") return <span className={styles.age}>{shortAge(session.created_at, now)}</span>;
  const { icon: Icon, label, className } = markIcons[mark];
  return (
    <span role="img" aria-label={label} className={className}>
      <Icon aria-hidden className={mark === "running" ? "spin" : undefined} />
    </span>
  );
}

const actionLabels: Record<SessionMenuItem["action"], string> = {
  pin: "Pin",
  unpin: "Unpin",
  rename: "Rename…",
  resume: "Resume",
  archive: "Archive",
  unarchive: "Unarchive",
  delete: "Delete…",
};

// shownMenu is the open menu's label and items, absent once the listing no
// longer holds its session or workspace.
function shownMenu(
  listing: readonly Workspace[],
  menu: { kind: "session" | "workspace" | "draft"; id: string },
  drafts: Drafts,
  onDiscard: (id: string) => void,
  onNew: ((id: string) => void) | undefined,
  onAction: (action: SessionAction, session: ListedSession) => void,
  onRemoveWorkspace: (workspace: Workspace) => void,
): { label: string; items: MenuItem[] } | undefined {
  if (menu.kind === "draft") {
    const draft = drafts.get(menu.id);
    return (
      draft && {
        label: draftTitle(draft),
        items: [{ label: "Discard Draft", onSelect: draft.creating ? undefined : () => onDiscard(draft.id) }],
      }
    );
  }
  if (menu.kind === "workspace") {
    const found = workspaceMenu(listing, menu.id);
    if (!found) return undefined;
    const { workspace, removable } = found;
    return {
      label: workspaceName(workspace.path),
      items: [
        { label: "New Session", onSelect: onNew && (() => onNew(workspace.workspace_id)) },
        { label: "Remove Workspace…", onSelect: removable ? () => onRemoveWorkspace(workspace) : undefined },
      ],
    };
  }
  const found = sessionMenu(listing, menu.id);
  if (!found) return undefined;
  const { session, items } = found;
  return {
    label: session.label,
    items: items.map(({ action, disabled }) => ({
      label: actionLabels[action],
      onSelect: disabled ? undefined : () => onAction(action, session),
    })),
  };
}

// WorkspaceHeading is a workspace group's heading. It collapses the group when
// toggles, and right-click or long press opens the workspace's menu.
function WorkspaceHeading({
  id,
  name,
  collapsed,
  toggles,
  onToggle,
  onMenu,
}: {
  id: string;
  name: string;
  collapsed: boolean;
  toggles: boolean;
  onToggle: () => void;
  onMenu: (id: string, at: Point) => void;
}) {
  const trigger = useMenuTrigger((at) => onMenu(id, at));
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <h2 {...trigger} className={styles.heading}>
      {toggles ? (
        <button type="button" aria-expanded={!collapsed} onClick={onToggle}>
          {name}
          <Chevron aria-hidden />
        </button>
      ) : (
        <span>{name}</span>
      )}
    </h2>
  );
}

const SessionRow = memo(function SessionRow({
  session,
  depth,
  family,
  selected,
  now,
  onSelect,
  onMenu,
  onToggleFamily,
}: {
  session: ListedSession;
  depth: number;
  family: SidebarRow["family"];
  selected: boolean;
  now: number;
  onSelect: (id: string) => void;
  onMenu: (id: string, at: Point) => void;
  onToggleFamily: (id: string) => void;
}) {
  const id = session.session_id;
  return (
    <Row
      title={session.label}
      selected={selected}
      depth={depth}
      emphasis={titleEmphasis(session)}
      disclosure={
        family && {
          open: family === "open",
          label: family === "open" ? "Hide Child Sessions" : "Show Child Sessions",
          onToggle: () => onToggleFamily(id),
        }
      }
      mark={<Mark session={session} now={now} />}
      onClick={() => onSelect(id)}
      onMenu={(at) => onMenu(id, at)}
    />
  );
});

export const Sidebar = memo(function Sidebar({
  listing,
  section,
  collapsed,
  openFamilies,
  selected,
  drafts,
  selectedDraft,
  onNew,
  onDraft,
  onDiscard,
  now,
  onToggleCollapsed,
  onToggleFamily,
  onSelect,
  onAction,
  onRemoveWorkspace,
}: {
  listing: readonly Workspace[];
  section: Section;
  collapsed: Collapsed;
  openFamilies: ReadonlySet<string>;
  selected?: string;
  selectedDraft?: string;
  drafts: Drafts;
  onNew?: (id: string) => void;
  onDraft: (id: string) => void;
  onDiscard: (id: string) => void;
  // now is the minute clock's time, which row ages count to.
  now: number;
  onToggleCollapsed: (section: Section, workspaceId: string) => void;
  onToggleFamily: (sessionId: string) => void;
  onSelect: (id: string) => void;
  onAction: (action: SessionAction, session: ListedSession) => void;
  onRemoveWorkspace: (workspace: Workspace) => void;
}) {
  const [menu, setMenu] = useState<{ kind: "session" | "workspace" | "draft"; id: string; at: Point }>();
  const openSessionMenu = useCallback((id: string, at: Point) => setMenu({ kind: "session", id, at }), []);
  const openWorkspaceMenu = useCallback((id: string, at: Point) => setMenu({ kind: "workspace", id, at }), []);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const shown = menu && shownMenu(listing, menu, drafts, onDiscard, onNew, onAction, onRemoveWorkspace);
  if (menu && !shown) setMenu(undefined);
  const groups = useMemo(
    () => sidebarGroups(listing, section, collapsed, openFamilies, drafts, selected),
    [listing, section, collapsed, openFamilies, drafts, selected],
  );
  if (!groups.length) return <p className={styles.empty}>{emptyText(section)}</p>;
  return (
    <div className={styles.groups}>
      {groups.map((group) => {
        return (
          <section key={group.id} aria-label={group.name}>
            <WorkspaceHeading
              id={group.id}
              name={group.name}
              collapsed={group.collapsed}
              toggles={group.toggles}
              onToggle={() => onToggleCollapsed(section, group.id)}
              onMenu={openWorkspaceMenu}
            />
            {group.rows.length + group.drafts.length > 0 && (
              <ul className={styles.list}>
                {group.drafts.map((draft) => (
                  <li key={`draft:${draft.id}`}>
                    <Row
                      title={draftTitle(draft)}
                      selected={selectedDraft === draft.id}
                      mark={
                        <span role="img" aria-label="Draft" className={styles.draft}>
                          <File aria-hidden />
                        </span>
                      }
                      onClick={() => onDraft(draft.id)}
                      onMenu={(at) => setMenu({ kind: "draft", id: draft.id, at })}
                    />
                  </li>
                ))}
                {group.rows.map(({ session, depth, family }) => (
                  <li key={session.session_id}>
                    <SessionRow
                      session={session}
                      depth={depth}
                      family={family}
                      selected={selected === session.session_id}
                      now={now}
                      onSelect={onSelect}
                      onMenu={openSessionMenu}
                      onToggleFamily={onToggleFamily}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {menu && shown && <Menu label={shown.label} at={menu.at} onClose={closeMenu} items={shown.items} />}
    </div>
  );
});
