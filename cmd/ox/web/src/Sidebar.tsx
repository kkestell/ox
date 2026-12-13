import {
  ChevronDown,
  ChevronRight,
  CircleSmall,
  File,
  FolderMinus,
  Pencil,
  SquarePen,
  SquareTerminal,
  Trash2,
} from "lucide-react";
import { memo, useCallback, useState } from "react";
import { classNames } from "./classNames.ts";
import { type Drafts, draftTitle } from "./drafts.ts";
import { Menu, type MenuItem } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import { useProcessBadge } from "./processes.ts";
import type { ListedSession, Workspace } from "./protocol.ts";
import { Row } from "./Row.tsx";
import { sessionMenuItems } from "./SessionMenu.tsx";
import styles from "./Sidebar.module.css";
import {
  type Collapsed,
  emptyText,
  type Motion,
  type Section,
  type SessionAction,
  type SessionStatus,
  type SidebarRow,
  sessionMenu,
  sessionStatus,
  shortAge,
  titleEmphasis,
  workspaceMenu,
  workspaceName,
} from "./sidebar.ts";
import { useSidebarMotion } from "./useSidebarMotion.ts";

const statusDots: Record<SessionStatus, { label: string; className: string }> = {
  waiting: { label: "Waiting", className: styles.waiting },
  running: { label: "Running", className: styles.running },
  unread: { label: "Unread", className: styles.unread },
  background: { label: "Background Work", className: styles.background },
  idle: { label: "Idle", className: styles.idle },
  archived: { label: "Archived", className: styles.archived },
};

// StatusDot is a session row's lead: a dot colored for its status, hollow
// while only background work runs and for an archived session.
function StatusDot({ session }: { session: ListedSession }) {
  const { label, className } = statusDots[sessionStatus(session)];
  return (
    <span role="img" aria-label={label} className={classNames(styles.dot, className)}>
      <CircleSmall aria-hidden />
    </span>
  );
}

// shownMenu is the open menu's label and items, absent once the listing no
// longer holds its session or workspace.
function shownMenu(
  listing: readonly Workspace[],
  menu: { kind: "session" | "workspace" | "draft"; id: string },
  drafts: Drafts,
  onDiscard: (id: string) => void,
  onNew: ((id: string) => void) | undefined,
  onAction: (action: SessionAction, session: ListedSession) => void,
  onRenameWorkspace: (workspace: Workspace) => void,
  onRemoveWorkspace: (workspace: Workspace) => void,
): { label: string; items: MenuItem[] } | undefined {
  if (menu.kind === "draft") {
    const draft = drafts.get(menu.id);
    return (
      draft && {
        label: draftTitle(draft),
        items: [
          { label: "Discard Draft", icon: Trash2, onSelect: draft.creating ? undefined : () => onDiscard(draft.id) },
        ],
      }
    );
  }
  if (menu.kind === "workspace") {
    const found = workspaceMenu(listing, menu.id);
    if (!found) return undefined;
    const { workspace, removable } = found;
    return {
      label: workspaceName(workspace),
      items: [
        { label: "New Session", icon: SquarePen, onSelect: onNew && (() => onNew(workspace.workspace_id)) },
        { label: "Rename…", icon: Pencil, onSelect: () => onRenameWorkspace(workspace) },
        {
          label: "Remove Workspace…",
          icon: FolderMinus,
          onSelect: removable ? () => onRemoveWorkspace(workspace) : undefined,
        },
      ],
    };
  }
  const found = sessionMenu(listing, menu.id);
  if (!found) return undefined;
  const { session, items } = found;
  return {
    label: session.label,
    items: sessionMenuItems(session, items, onAction),
  };
}

// WorkspaceHeading is a workspace group's heading. It collapses the group when
// toggles, ends with a new session button when onNew is given, and right-click
// or long press opens the workspace's menu.
function WorkspaceHeading({
  id,
  name,
  collapsed,
  toggles,
  onToggle,
  onNew,
  onMenu,
}: {
  id: string;
  name: string;
  collapsed: boolean;
  toggles: boolean;
  onToggle: () => void;
  onNew?: () => void;
  onMenu: (id: string, at: Point) => void;
}) {
  const trigger = useMenuTrigger((at) => onMenu(id, at));
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <div {...trigger} className={styles.headingRow}>
      <h2 className={styles.heading}>
        {toggles ? (
          <button type="button" aria-expanded={!collapsed} onClick={onToggle}>
            {name}
            <Chevron aria-hidden />
          </button>
        ) : (
          <span>{name}</span>
        )}
      </h2>
      {onNew && (
        <button
          type="button"
          className={styles.newSession}
          aria-label={`New Session in ${name}`}
          title="New Session"
          onClick={onNew}
        >
          <SquarePen aria-hidden />
        </button>
      )}
    </div>
  );
}

const SessionRow = memo(function SessionRow({
  row: { session, guides, stem, family },
  selected,
  now,
  onSelect,
  onMenu,
  onToggleFamily,
}: {
  row: SidebarRow;
  selected: boolean;
  now: number;
  onSelect: (id: string) => void;
  onMenu: (id: string, at: Point) => void;
  onToggleFamily: (id: string) => void;
}) {
  const id = session.session_id;
  const count = useProcessBadge(session.process_starts);
  return (
    <Row
      title={session.label}
      selected={selected}
      depth={guides.length}
      tree={{ guides, stem }}
      lead={<StatusDot session={session} />}
      {...titleEmphasis(session)}
      disclosure={
        family && {
          open: family === "open",
          label: family === "open" ? "Hide Child Sessions" : "Show Child Sessions",
          onToggle: () => onToggleFamily(id),
        }
      }
      titleTooltip={shortAge(session.created_at, now)}
      mark={
        count > 0 && <SquareTerminal role="img" aria-label="Has active shell commands" className={styles.processMark} />
      }
      onClick={() => onSelect(id)}
      onMenu={(at) => onMenu(id, at)}
    />
  );
});

export const Sidebar = memo(function Sidebar({
  listing,
  section,
  collapsed,
  closedFamilies,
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
  onRenameWorkspace,
  onRemoveWorkspace,
}: {
  listing: readonly Workspace[];
  section: Section;
  collapsed: Collapsed;
  closedFamilies: ReadonlySet<string>;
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
  onRenameWorkspace: (workspace: Workspace) => void;
  onRemoveWorkspace: (workspace: Workspace) => void;
}) {
  const [menu, setMenu] = useState<{ kind: "session" | "workspace" | "draft"; id: string; at: Point }>();
  const openSessionMenu = useCallback((id: string, at: Point) => setMenu({ kind: "session", id, at }), []);
  const openWorkspaceMenu = useCallback((id: string, at: Point) => setMenu({ kind: "workspace", id, at }), []);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const shown =
    menu && shownMenu(listing, menu, drafts, onDiscard, onNew, onAction, onRenameWorkspace, onRemoveWorkspace);
  if (menu && !shown) setMenu(undefined);
  const { groups, container, ended } = useSidebarMotion(listing, section, collapsed, closedFamilies, drafts);
  // A list or run that opens or closes unfolds or folds as one block.
  const motionProps = (motion: Motion) => ({
    className: styles[motion],
    inert: motion === "closing",
    "aria-hidden": motion === "closing" || undefined,
    onAnimationEnd: ended,
    onAnimationCancel: ended,
  });
  if (!groups.length) return <p className={styles.empty}>{emptyText(section)}</p>;
  const sessionItem = (row: SidebarRow) => (
    <li key={row.session.session_id} data-row={row.session.session_id}>
      <SessionRow
        row={row}
        selected={selected === row.session.session_id}
        now={now}
        onSelect={onSelect}
        onMenu={openSessionMenu}
        onToggleFamily={onToggleFamily}
      />
    </li>
  );
  return (
    <div ref={container} className={styles.groups}>
      {groups.map((group) => {
        const list = group.rows.length + group.drafts.length > 0 && (
          <ul className={styles.list}>
            {group.drafts.map((draft) => (
              <li key={`draft:${draft.id}`} data-row={`draft:${draft.id}`}>
                <Row
                  title={draftTitle(draft)}
                  selected={selectedDraft === draft.id}
                  lead={
                    <span role="img" aria-label="Draft" className={styles.draft}>
                      <File aria-hidden />
                    </span>
                  }
                  onClick={() => onDraft(draft.id)}
                  onMenu={(at) => setMenu({ kind: "draft", id: draft.id, at })}
                />
              </li>
            ))}
            {group.runs.flatMap(({ motion, rows }) =>
              motion ? (
                // The wrappers leave the rows' list items in the group's list.
                <li key={`${motion}:${rows[0].session.session_id}`} role="none" {...motionProps(motion)}>
                  <ul role="none" className={styles.list}>
                    {rows.map(sessionItem)}
                  </ul>
                </li>
              ) : (
                rows.map(sessionItem)
              ),
            )}
          </ul>
        );
        return (
          <section key={group.id} aria-label={group.name}>
            <WorkspaceHeading
              id={group.id}
              name={group.name}
              collapsed={group.collapsed}
              toggles={group.toggles}
              onToggle={() => onToggleCollapsed(section, group.id)}
              onNew={section === "workspaces" && onNew ? () => onNew(group.id) : undefined}
              onMenu={openWorkspaceMenu}
            />
            {group.motion && list ? <div {...motionProps(group.motion)}>{list}</div> : list}
          </section>
        );
      })}
      {menu && shown && <Menu label={shown.label} at={menu.at} onClose={closeMenu} items={shown.items} />}
    </div>
  );
});
