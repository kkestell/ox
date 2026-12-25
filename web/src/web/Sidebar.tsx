import {
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleSmall,
  File,
  FolderGit2,
  FolderMinus,
  SquarePen,
  Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { SessionId, SessionSummary } from "./session";
import { CheckoutMarks } from "./Changes";
import { classNames } from "./classNames";
import {
  type Draft,
  draftTitle,
  folderName,
  type Group,
  phaseLabels,
  type SessionNode,
  sessionTitle,
} from "./groups";
import { Menu, type MenuHandle, menuTrigger } from "./Menu";
import { ProcessesMark } from "./Processes";
import { type Place, straysOf, unfinished } from "./repositories";
import { Row } from "./Row";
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

function GroupHeading({
  group,
  collapsed,
}: {
  group: Group;
  collapsed: boolean;
}) {
  const menu = useRef<MenuHandle>(null);
  const place = usePlace(group.path);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <>
      <div {...menuTrigger(menu)} className={styles.headingRow}>
        <h2 className={styles.heading} title={group.path}>
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={() => store.toggleCollapsed(group.path)}
          >
            <span className={styles.name}>{group.name}</span>
            <Chevron aria-hidden />
          </button>
        </h2>
        {place && <CheckoutMarks place={place} />}
        <button
          type="button"
          className={styles.newSession}
          aria-label={`New Session in ${group.name}`}
          title="New Session"
          onClick={() => store.newDraft(group.path)}
        >
          <SquarePen aria-hidden />
        </button>
      </div>
      <Menu
        ref={menu}
        label={group.name}
        items={[
          {
            id: "new",
            label: "New Session",
            icon: SquarePen,
            onSelect: () => store.newDraft(group.path),
          },
          {
            id: "remove",
            label: "Remove Workspace",
            icon: FolderMinus,
            // Only an empty group: removal unlists the folder, and one that
            // still holds sessions or drafts would stay anyway.
            onSelect:
              group.sessions.length === 0 &&
              group.archived.length === 0 &&
              group.drafts.length === 0
                ? () => void store.removeWorkspace(group.path)
                : undefined,
          },
        ]}
      />
    </>
  );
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
          <FolderGit2 aria-hidden />
        </span>
      }
      trail={<CheckoutMarks place={place} />}
      onClick={() => store.navigate({ kind: "checkout", id: path })}
    />
  );
}

/**
 * A session's row, with its children listed beneath it, a step in. One that
 * works in another checkout than its `group` shows the state of that. An
 * archived one's menu unarchives it.
 */
function SessionItem({
  node: { session, children },
  group,
  selected,
}: {
  node: SessionNode;
  /** The path of the group it lists in. */
  group: string;
  selected: SessionId | null;
}) {
  const menu = useRef<MenuHandle>(null);
  const home = usePlace(group);
  const place = usePlace(session.cwd);
  const own =
    !session.archived && place?.checkout.path !== home?.checkout.path
      ? place
      : null;
  return (
    <li>
      <Row
        title={sessionTitle(session)}
        selected={session.id === selected}
        lead={<StatusDot session={session} />}
        strong={session.unread !== null}
        trail={
          (session.processStarts.length > 0 ||
            session.unread !== null ||
            (own && unfinished(own.checkout))) && (
            <>
              {own && <CheckoutMarks place={own} />}
              {session.processStarts.length > 0 && (
                <ProcessesMark starts={session.processStarts} />
              )}
              {session.unread !== null && (
                <span
                  role="img"
                  aria-label="Unread"
                  className={styles.unread}
                />
              )}
            </>
          )
        }
        onClick={() => store.navigate({ kind: "session", id: session.id })}
        {...(session.archived ? { menu } : {})}
      />
      {children.length > 0 && (
        <ul className={`${styles.list} ${styles.children}`}>
          {children.map((child) => (
            <SessionItem
              key={child.session.id}
              node={child}
              group={group}
              selected={selected}
            />
          ))}
        </ul>
      )}
      {session.archived && (
        <Menu
          ref={menu}
          label={sessionTitle(session)}
          items={[
            {
              id: "unarchive",
              label: "Unarchive",
              icon: ArchiveRestore,
              onSelect: () => void store.unarchive(session.id),
            },
          ]}
        />
      )}
    </li>
  );
}

/** A group's archived sessions, under a heading that shows and hides them. */
function ArchivedSessions({
  families,
  group,
  selected,
}: {
  families: SessionNode[];
  /** The group's path. */
  group: string;
  selected: SessionId | null;
}) {
  const [shown, setShown] = useState(false);
  const Chevron = shown ? ChevronDown : ChevronRight;
  return (
    <>
      <h3 className={styles.archived}>
        <button
          type="button"
          aria-expanded={shown}
          onClick={() => setShown(!shown)}
        >
          Archived
          <Chevron aria-hidden />
        </button>
      </h3>
      {shown && (
        <ul className={styles.list} aria-label="Archived">
          {families.map((node) => (
            <SessionItem
              key={node.session.id}
              node={node}
              group={group}
              selected={selected}
            />
          ))}
        </ul>
      )}
    </>
  );
}

/** The sessions, grouped by workspace, and the drafts among them. */
export function Sidebar() {
  // Parts, not the server state: that changes with every streamed chunk of
  // the watched session, which the sidebar does not show.
  const shown = useGroups();
  const route = useStore((state) => state.route);
  const collapsed = useStore((state) => state.collapsed);
  const repositories = useRepositories();
  const strays = useMemo(
    () => straysOf(shown ?? [], repositories),
    [shown, repositories],
  );
  if (!shown) return null;
  const selectedSession = route.kind === "session" ? route.id : null;
  return (
    <div className={styles.groups}>
      {shown.length === 0 && <p className={styles.empty}>No workspaces</p>}
      {shown.map((group) => {
        const closed = collapsed.has(group.path);
        return (
          <section key={group.path} aria-label={group.name}>
            <GroupHeading group={group} collapsed={closed} />
            {!closed && (
              <ul className={styles.list}>
                {group.drafts.map((draft) => (
                  <li key={draft.id}>
                    <DraftRow
                      draft={draft}
                      selected={route.kind === "draft" && route.id === draft.id}
                    />
                  </li>
                ))}
                {group.sessions.map((node) => (
                  <SessionItem
                    key={node.session.id}
                    node={node}
                    group={group.path}
                    selected={selectedSession}
                  />
                ))}
                {strays.get(group.path)?.map((place) => (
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
            {!closed && group.archived.length > 0 && (
              <ArchivedSessions
                families={group.archived}
                group={group.path}
                selected={selectedSession}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}
