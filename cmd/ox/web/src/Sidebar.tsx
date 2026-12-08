import { Archive, ChevronDown, ChevronRight, Folder, Zap } from "lucide-react";
import { memo, useMemo } from "react";
import type { ListedSession, Workspace } from "./protocol.ts";
import { Row } from "./Row.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import styles from "./Sidebar.module.css";
import { type Collapsed, emptyText, type Section, type SidebarRow, sidebarGroups } from "./sidebar.ts";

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
  depth,
  family,
  selected,
  onSelect,
  onToggleFamily,
}: {
  session: ListedSession;
  depth: number;
  family: SidebarRow["family"];
  selected: boolean;
  onSelect: (id: string) => void;
  onToggleFamily: (id: string) => void;
}) {
  const id = session.session_id;
  return (
    <Row
      title={session.label}
      selected={selected}
      depth={depth}
      disclosure={
        family && {
          open: family === "open",
          label: family === "open" ? "Hide Child Sessions" : "Show Child Sessions",
          onToggle: () => onToggleFamily(id),
        }
      }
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
  onToggleCollapsed,
  onToggleFamily,
  onSelect,
}: {
  listing: readonly Workspace[];
  section: Section;
  collapsed: Collapsed;
  openFamilies: ReadonlySet<string>;
  selected?: string;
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
