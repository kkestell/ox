import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleSmall,
  File,
  FolderMinus,
  Pencil,
  Split,
  SquarePen,
  Trash2,
} from "lucide-react";
import { type RefObject, useMemo, useRef, useState } from "react";
import type { SessionId, SessionSummary } from "./session";
import { CheckoutMarks } from "./Changes";
import { classNames } from "./classNames";
import {
  type Draft,
  draftTitle,
  folderName,
  type Group,
  phaseLabels,
  type Section,
  sessionTitle,
  type ShownGroup,
  shownGroups,
  type ShownSession,
  shownSessions,
} from "./groups";
import { Menu, type MenuHandle, menuTrigger } from "./Menu";
import { ProcessesMark } from "./Processes";
import { type Place, straysOf, unfinished } from "./repositories";
import { Row } from "./Row";
import { sessionAction } from "./sessionAction";
import styles from "./Sidebar.module.css";
import { store, useGroups, usePlace, useRepositories, useStore } from "./store";

/** A session row's lead: a dot colored for its phase, or an alert for a call waiting for approval. */
function StatusDot({ session }: { session: SessionSummary }) {
  const Icon = session.asking ? CircleAlert : CircleSmall;
  return (
    <span
      role="img"
      aria-label={
        session.asking ? "Waiting for approval" : phaseLabels[session.phase]
      }
      className={classNames(
        styles.dot,
        session.asking ? styles.asking : styles[session.phase],
      )}
    >
      <Icon aria-hidden />
    </span>
  );
}

const draftLead = (
  <span role="img" aria-label="Draft" className={styles.icon}>
    <File aria-hidden />
  </span>
);

/** A workspace's menu. */
function WorkspaceMenu({
  group,
  ref,
}: {
  group: Group;
  ref: RefObject<MenuHandle | null>;
}) {
  const { path, name, sessions, archived, drafts } = group;
  const empty =
    sessions.length === 0 && archived.length === 0 && drafts.length === 0;
  return (
    <Menu
      ref={ref}
      label={name}
      items={[
        {
          id: "new",
          label: "New Session",
          icon: SquarePen,
          onSelect: () => store.newDraft(path),
        },
        {
          id: "rename",
          label: "Rename…",
          icon: Pencil,
          onSelect: () => store.showRenameWorkspace(path),
        },
        {
          id: "remove",
          label: "Remove Workspace…",
          icon: FolderMinus,
          onSelect: empty ? () => store.showRemoveWorkspace(path) : undefined,
        },
      ]}
    />
  );
}

/** A workspace's heading, which opens and closes its group if anything is in it. */
function GroupHeading({
  shown: { key, group },
  open,
  startsSessions,
}: {
  shown: ShownGroup;
  /** Null if nothing is in it. */
  open: boolean | null;
  /** Whether it has the button that starts a session. */
  startsSessions: boolean;
}) {
  const menu = useRef<MenuHandle>(null);
  const place = usePlace(group.path);
  return (
    <>
      <div {...menuTrigger(menu)} className={styles.headingRow}>
        <h2 className={styles.heading} title={group.path}>
          {open === null ? (
            <span>
              <span className={styles.name}>{group.name}</span>
            </span>
          ) : (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => store.toggleCollapsed(key)}
            >
              <span className={styles.name}>{group.name}</span>
              <Chevron open={open} />
            </button>
          )}
        </h2>
        {place && <CheckoutMarks place={place} />}
        {startsSessions && (
          <button
            type="button"
            className={styles.newSession}
            aria-label={`New Session in ${group.name}`}
            title="New Session"
            onClick={() => store.newDraft(group.path)}
          >
            <SquarePen aria-hidden />
          </button>
        )}
      </div>
      <WorkspaceMenu ref={menu} group={group} />
    </>
  );
}

function Chevron({ open }: { open: boolean }) {
  return open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />;
}

function DraftRow({ draft, selected }: { draft: Draft; selected: boolean }) {
  const menu = useRef<MenuHandle>(null);
  return (
    <>
      <Row
        title={draftTitle(draft)}
        selected={selected}
        lead={draftLead}
        onClick={() => store.navigate({ kind: "draft", id: draft.id })}
        menu={menu}
      />
      <Menu
        ref={menu}
        label={draftTitle(draft)}
        items={[
          {
            id: "discard",
            label: "Discard Draft",
            icon: Trash2,
            onSelect: draft.pending
              ? undefined
              : () => store.discardDraft(draft.id),
          },
        ]}
      />
    </>
  );
}

/** The row of a checkout that has unfinished work but no session at it. */
function StrayRow({ place, selected }: { place: Place; selected: boolean }) {
  const { path } = place.checkout;
  return (
    <Row
      title={folderName(path)}
      selected={selected}
      lead={
        <span role="img" aria-label="Checkout" className={styles.icon}>
          <Split aria-hidden />
        </span>
      }
      trail={<CheckoutMarks place={place} />}
      onClick={() => store.navigate({ kind: "checkout", id: path })}
    />
  );
}

/**
 * A session's row, with the children that show listed beneath it, a step in.
 * One that works in another checkout than its `group` shows the state of that.
 */
function SessionItem({
  shown: { session, parent, children },
  group,
  selected,
  families,
  onToggle,
}: {
  shown: ShownSession;
  /** The path of the group it lists in. */
  group: string;
  selected: SessionId | null;
  /** The sessions whose children all show. */
  families: ReadonlySet<SessionId>;
  /** Shows or hides the children of one. */
  onToggle: (id: SessionId) => void;
}) {
  const menu = useRef<MenuHandle>(null);
  const linked = useStore((state) => state.link === "open");
  const home = usePlace(group);
  const place = usePlace(session.cwd);
  const own =
    !session.archived && place?.checkout.path !== home?.checkout.path
      ? place
      : null;
  const { id, processStarts, unread, archived } = session;
  const marked =
    processStarts.length > 0 ||
    unread !== null ||
    (own && unfinished(own.checkout));
  const open = families.has(id);
  const label = open ? "Hide Child Sessions" : "Show Child Sessions";
  return (
    <li>
      <Row
        title={sessionTitle(session)}
        selected={id === selected}
        lead={<StatusDot session={session} />}
        strong={unread !== null}
        toggle={
          parent && (
            <button
              type="button"
              className={styles.family}
              aria-label={label}
              title={label}
              onClick={(event) => {
                event.stopPropagation();
                onToggle(id);
              }}
            >
              <Chevron open={open} />
            </button>
          )
        }
        trail={
          marked && (
            <>
              {own && <CheckoutMarks place={own} />}
              {processStarts.length > 0 && (
                <ProcessesMark starts={processStarts} />
              )}
              {unread !== null && (
                <span
                  role="img"
                  aria-label="Unread"
                  className={styles.unread}
                />
              )}
            </>
          )
        }
        onClick={() => store.navigate({ kind: "session", id })}
        menu={menu}
      />
      <Menu
        ref={menu}
        label={sessionTitle(session)}
        items={[sessionAction(id, archived, linked)]}
      />
      {children.length > 0 && (
        <ul className={`${styles.list} ${styles.children}`}>
          {children.map((child) => (
            <SessionItem
              key={child.session.id}
              shown={child}
              group={group}
              selected={selected}
              families={families}
              onToggle={onToggle}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** What each section goes by. */
export const sectionTitles: Record<Section, string> = {
  active: "Active",
  workspaces: "Workspaces",
  archived: "Archived",
};

const emptyTexts: Record<Section, string> = {
  active: "No Active Sessions",
  workspaces: "No Workspaces",
  archived: "No Archived Sessions",
};

/** `section` of the sessions and drafts, by workspace. */
export function Sidebar({ section }: { section: Section }) {
  // Parts, not the server state: that changes with every streamed chunk of
  // the watched session, which the sidebar does not show.
  const all = useGroups();
  const route = useStore((state) => state.route);
  const collapsed = useStore((state) => state.collapsed);
  const repositories = useRepositories();
  const strays = useMemo(
    () => straysOf(all ?? [], repositories),
    [all, repositories],
  );
  /** The sessions whose children all show. */
  const [families, setFamilies] = useState<ReadonlySet<SessionId>>(new Set());
  if (!all) return null;
  const toggleFamily = (id: SessionId) => {
    const next = new Set(families);
    if (!next.delete(id)) next.add(id);
    setFamilies(next);
  };
  const shown = shownGroups(all, section);
  return (
    <div className={styles.groups}>
      {shown.length === 0 && (
        <p className={styles.empty}>{emptyTexts[section]}</p>
      )}
      {shown.map((each) => {
        const { key, group, drafts, sessions } = each;
        const checkouts =
          (section === "workspaces" && strays.get(group.path)) || [];
        const rows = drafts.length + sessions.length + checkouts.length;
        const open = rows > 0 && !collapsed.has(key);
        return (
          <section key={key} aria-label={group.name}>
            <GroupHeading
              shown={each}
              open={rows > 0 ? open : null}
              startsSessions={section !== "archived"}
            />
            {open && (
              <ul className={styles.list}>
                {drafts.map((draft) => (
                  <li key={draft.id}>
                    <DraftRow
                      draft={draft}
                      selected={route.kind === "draft" && route.id === draft.id}
                    />
                  </li>
                ))}
                {shownSessions(sessions, families).map((session) => (
                  <SessionItem
                    key={session.session.id}
                    shown={session}
                    group={group.path}
                    selected={route.kind === "session" ? route.id : null}
                    families={families}
                    onToggle={toggleFamily}
                  />
                ))}
                {checkouts.map((place) => (
                  <li key={place.checkout.path}>
                    <StrayRow
                      place={place}
                      selected={
                        route.kind === "checkout" &&
                        route.id === place.checkout.path
                      }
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
