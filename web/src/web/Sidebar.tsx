import {
  ChevronDown,
  ChevronRight,
  FolderMinus,
  Pencil,
  SquarePen,
  Trash2,
} from "lucide-react";
import { type RefObject, useRef } from "react";
import type { SessionId } from "./session";
import { CheckoutMarks } from "./Changes";
import {
  type Draft,
  draftTitle,
  type Group,
  type Section,
  type SessionNode,
  sessionTitle,
  type ShownGroup,
  shownGroups,
} from "./groups";
import { Menu, type MenuHandle, menuTrigger } from "./Menu";
import { JobsMark, ProcessesMark } from "./Processes";
import { needing } from "./pulls";
import { unfinished } from "./repositories";
import { Row } from "./Row";
import { sessionActions } from "./sessionActions";
import { DraftSpace, PullRequestIcon, StatusDot } from "./SessionMarks";
import styles from "./Sidebar.module.css";
import { store, useGroups, usePlace, useStore } from "./store";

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
}: {
  shown: ShownGroup;
  /** Null if nothing is in it. */
  open: boolean | null;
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
        look="dim"
        lead={<DraftSpace />}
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

/**
 * A session's row, with its children listed beneath it, a step in. One that
 * works in another checkout than its `group` shows the state of that.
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
  const linked = useStore((state) => state.link === "open");
  const home = usePlace(group);
  const place = usePlace(session.cwd);
  const own =
    !session.archived && place?.checkout.path !== home?.checkout.path
      ? place
      : null;
  const { id, processStarts, jobs, unread, archived } = session;
  const scheduled = jobs.length > 0 && !archived;
  const marked =
    processStarts.length > 0 || scheduled || (own && unfinished(own.checkout));
  return (
    <li>
      <Row
        title={sessionTitle(session)}
        selected={id === selected}
        look={unread !== null ? "unread" : session.asking ? "plain" : "dim"}
        lead={<StatusDot session={session} />}
        trail={
          marked && (
            <>
              {own && <CheckoutMarks place={own} />}
              {processStarts.length > 0 && (
                <ProcessesMark starts={processStarts} />
              )}
              {scheduled && <JobsMark />}
            </>
          )
        }
        onClick={() => store.navigate({ kind: "session", id })}
        menu={menu}
      />
      <Menu
        ref={menu}
        label={sessionTitle(session)}
        items={sessionActions(id, archived, linked)}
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
    </li>
  );
}

/** The row that shows the pull requests, with how many need the user. */
function PullRequestsRow() {
  const selected = useStore(({ route }) => route.kind === "pulls");
  const count = useStore(({ server }) =>
    needing(server?.pullRequests?.pulls ?? []),
  );
  return (
    <Row
      title="Pull Requests"
      selected={selected}
      lead={<PullRequestIcon />}
      trail={count > 0 && <span className={styles.count}>{count}</span>}
      onClick={() => store.navigate({ kind: "pulls" })}
    />
  );
}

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
  if (!all) return null;
  const shown = shownGroups(all, section);
  return (
    <div className={styles.groups}>
      <div className={styles.pullRequests}>
        <PullRequestsRow />
      </div>
      {shown.length === 0 && (
        <p className={styles.empty}>{emptyTexts[section]}</p>
      )}
      {shown.map((each) => {
        const { key, group, drafts, sessions } = each;
        const rows = drafts.length + sessions.length;
        const open = rows > 0 && !collapsed.has(key);
        return (
          <section key={key} aria-label={group.name}>
            <GroupHeading shown={each} open={rows > 0 ? open : null} />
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
                {sessions.map((node) => (
                  <SessionItem
                    key={node.session.id}
                    node={node}
                    group={group.path}
                    selected={route.kind === "session" ? route.id : null}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
