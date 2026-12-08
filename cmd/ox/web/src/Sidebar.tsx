import {
  Archive,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Folder,
  Loader,
  type LucideIcon,
  MessageSquare,
  Zap,
} from "lucide-react";
import { memo, useMemo } from "react";
import type { ListedSession, Workspace } from "./protocol.ts";
import { Row } from "./Row.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import styles from "./Sidebar.module.css";
import {
  type Collapsed,
  emptyText,
  type Section,
  type SessionMark,
  type SidebarRow,
  sessionMark,
  shortAge,
  sidebarGroups,
  titleEmphasis,
} from "./sidebar.ts";

const sections = [
  { value: "active", label: "Active", icon: Zap },
  { value: "workspaces", label: "Workspaces", icon: Folder },
  { value: "archived", label: "Archived", icon: Archive },
] as const;

export function SectionControl({ section, onChange }: { section: Section; onChange: (section: Section) => void }) {
  return <SegmentedControl label="Sections" options={sections} value={section} onChange={onChange} />;
}

const markIcons: Record<Exclude<SessionMark, "age">, { icon: LucideIcon; label: string; className: string }> = {
  waiting: { icon: CircleAlert, label: "Waiting", className: styles.waiting },
  running: { icon: Loader, label: "Running", className: styles.running },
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
      <Icon aria-hidden />
    </span>
  );
}

const SessionRow = memo(function SessionRow({
  session,
  depth,
  family,
  selected,
  now,
  onSelect,
  onToggleFamily,
}: {
  session: ListedSession;
  depth: number;
  family: SidebarRow["family"];
  selected: boolean;
  now: number;
  onSelect: (id: string) => void;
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
    />
  );
});

export function Sidebar({
  listing,
  section,
  collapsed,
  openFamilies,
  selected,
  now,
  onToggleCollapsed,
  onToggleFamily,
  onSelect,
}: {
  listing: readonly Workspace[];
  section: Section;
  collapsed: Collapsed;
  openFamilies: ReadonlySet<string>;
  selected?: string;
  // now is the minute clock's time, which row ages count to.
  now: number;
  onToggleCollapsed: (section: Section, workspaceId: string) => void;
  onToggleFamily: (sessionId: string) => void;
  onSelect: (id: string) => void;
}) {
  const groups = useMemo(
    () => sidebarGroups(listing, section, collapsed, openFamilies),
    [listing, section, collapsed, openFamilies],
  );
  if (!groups.length) return <p className={styles.empty}>{emptyText(section)}</p>;
  return (
    <div className={styles.groups}>
      {groups.map((group) => {
        const Chevron = group.collapsed ? ChevronRight : ChevronDown;
        return (
          <section key={group.id} aria-label={group.name}>
            <h2 className={styles.heading}>
              {group.rows.length ? (
                <button
                  type="button"
                  aria-expanded={!group.collapsed}
                  onClick={() => onToggleCollapsed(section, group.id)}
                >
                  {group.name}
                  <Chevron aria-hidden />
                </button>
              ) : (
                <span>{group.name}</span>
              )}
            </h2>
            {!group.collapsed && group.rows.length > 0 && (
              <ul className={styles.list}>
                {group.rows.map(({ session, depth, family }) => (
                  <li key={session.session_id}>
                    <SessionRow
                      session={session}
                      depth={depth}
                      family={family}
                      selected={selected === session.session_id}
                      now={now}
                      onSelect={onSelect}
                      onToggleFamily={onToggleFamily}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
