import { Archive, ChevronDown, ChevronRight, Folder, Zap } from "lucide-react";
import { memo, useMemo } from "react";
import type { ListedSession, Workspace } from "./protocol.ts";
import { Row } from "./Row.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import styles from "./Sidebar.module.css";
import { type Collapsed, emptyText, type Section, sidebarGroups } from "./sidebar.ts";

const sections = [
  { value: "active", label: "Active", icon: Zap },
  { value: "workspaces", label: "Workspaces", icon: Folder },
  { value: "archived", label: "Archived", icon: Archive },
] as const;

export function SectionControl({ section, onChange }: { section: Section; onChange: (section: Section) => void }) {
  return <SegmentedControl label="Sections" options={sections} value={section} onChange={onChange} />;
}

const SessionRow = memo(function SessionRow({
  session,
  selected,
  onSelect,
}: {
  session: ListedSession;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return <Row title={session.label} selected={selected} onClick={() => onSelect(session.session_id)} />;
});

export function Sidebar({
  listing,
  section,
  collapsed,
  selected,
  onToggle,
  onSelect,
}: {
  listing: readonly Workspace[];
  section: Section;
  collapsed: Collapsed;
  selected?: string;
  onToggle: (section: Section, workspaceId: string) => void;
  onSelect: (id: string) => void;
}) {
  const groups = useMemo(() => sidebarGroups(listing, section, collapsed), [listing, section, collapsed]);
  if (!groups.length) return <p className={styles.empty}>{emptyText(section)}</p>;
  return (
    <div className={styles.groups}>
      {groups.map((group) => {
        const Chevron = group.collapsed ? ChevronRight : ChevronDown;
        return (
          <section key={group.id} aria-label={group.name}>
            <h2 className={styles.heading}>
              {group.sessions.length ? (
                <button type="button" aria-expanded={!group.collapsed} onClick={() => onToggle(section, group.id)}>
                  {group.name}
                  <Chevron aria-hidden />
                </button>
              ) : (
                <span>{group.name}</span>
              )}
            </h2>
            {!group.collapsed && group.sessions.length > 0 && (
              <ul className={styles.list}>
                {group.sessions.map((session) => (
                  <li key={session.session_id}>
                    <SessionRow session={session} selected={selected === session.session_id} onSelect={onSelect} />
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
