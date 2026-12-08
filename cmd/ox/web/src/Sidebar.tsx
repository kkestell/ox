import {
  createEffect,
  createMemo,
  createProjection,
  createSignal,
  createUniqueId,
  For,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import type { Selection } from "./App";
import { Icon, type SymbolName } from "./Icon";
import { Menu, type MenuAt, type MenuItem } from "./Menu";
import type { Draft } from "./NewSessionView";
import { type Session, useOx } from "./ox";
import { useShell } from "./Shell";
import { Spinner } from "./Spinner";
import {
  callsForUser,
  directoryName,
  draftLabel,
  emptySectionText,
  type GroupList,
  groupLists,
  type Listing,
  listRows,
  neighbors,
  type SessionMark,
  type SidebarEntry,
  type SidebarItem,
  type SidebarRow,
  type SidebarSection,
  sectionTitles,
  selectedRow,
  sessionGroups,
  sessionMark,
  sessionStatus,
  shortAge,
  sidebarSections,
} from "./sidebarModel";
import { NoListing } from "./Toolbar";

const sectionSymbols: Record<SidebarSection, SymbolName> = {
  active: "bolt",
  workspaces: "folder",
  archived: "archivebox",
};

type MenuRequest = { target: { kind: "session" | "workspace" | "draft"; id: string }; at: MenuAt };

// longPressMs is how long a touch rests on a row before its menu opens, as
// iOS opens a context menu.
const longPressMs = 500;
// longPressSlop is how far a touch may move and still open the menu.
const longPressSlop = 10;

// createMenuOpener opens a row's or heading's menu at a secondary click, the
// keyboard's menu key, or a long press, and keeps the click that ends a long
// press from selecting.
function createMenuOpener(open: (at: MenuAt) => void) {
  let press: { timer: number; x: number; y: number } | undefined;
  const [pressed, setPressed] = createSignal(false);
  const cancel = () => {
    if (press) clearTimeout(press.timer);
    press = undefined;
  };
  onSettled(() => cancel);
  return {
    onContextMenu(event: MouseEvent) {
      event.preventDefault();
      cancel();
      if (event.clientX === 0 && event.clientY === 0 && event.currentTarget instanceof HTMLElement) {
        open({ element: event.currentTarget });
      } else {
        open({ point: { x: event.clientX, y: event.clientY } });
      }
    },
    onPointerDown(event: PointerEvent) {
      setPressed(false);
      if (event.pointerType !== "touch") return;
      const { clientX: x, clientY: y } = event;
      cancel();
      press = {
        x,
        y,
        timer: window.setTimeout(() => {
          press = undefined;
          setPressed(true);
          open({ point: { x, y } });
        }, longPressMs),
      };
    },
    onPointerMove(event: PointerEvent) {
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > longPressSlop) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // pressed is whether the click that follows ended a long press.
    pressed,
  };
}

// createReducedMotion follows the user's Reduce Motion setting for the
// sidebar's lifetime, including a change while titles shimmer.
function createReducedMotion() {
  const query = matchMedia("(prefers-reduced-motion: reduce)");
  const [reduced, setReduced] = createSignal(query.matches);
  onSettled(() => {
    const change = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  });
  return reduced;
}

// shimmer sweeps a band of the secondary label color across a title from its
// leading to its trailing edge in 1.4 s, eased as smoothstep, and pauses 1.2 s
// past the trailing edge. Each sweep starts at the document's time origin, so
// every row's shimmer keeps the same clock. The stylesheet draws the band at
// the background's position.
const shimmerSweep = 1400;
const shimmerPause = 1200;
const shimmerKeyframes: Keyframe[] = [
  { offset: 0, backgroundPositionX: "90%", easing: "cubic-bezier(0.333, 0, 0.667, 1)" },
  { offset: shimmerSweep / (shimmerSweep + shimmerPause), backgroundPositionX: "10%" },
  { offset: 1, backgroundPositionX: "10%" },
];

// Title is a row's title on one line, which fades over its last 24 points
// when cut short, and shimmers while the row calls for the user.
function Title(props: { id?: string; text: string; shimmer?: boolean }) {
  let title!: HTMLSpanElement;
  createEffect(
    () => props.shimmer === true,
    (shimmering) => {
      if (!shimmering) return;
      const animation = title.animate(shimmerKeyframes, {
        duration: shimmerSweep + shimmerPause,
        iterations: Number.POSITIVE_INFINITY,
      });
      animation.startTime = 0;
      return () => animation.cancel();
    },
  );
  return (
    <span ref={title} id={props.id} class={["title", { shimmer: props.shimmer }]}>
      {props.text}
    </span>
  );
}

// Mark is a session's trailing mark: an orange exclamation mark while it
// waits on the user, a spinner while it runs, a speech bubble in the accent
// color while unread, a clock while background work runs, and otherwise the
// time since it was created.
function Mark(props: { mark: SessionMark; createdAt: number; now: number }) {
  return (
    <Switch>
      <Match when={props.mark === "waiting"}>
        <span class="waiting">
          <Icon name="exclamationmark.circle.fill" />
        </span>
      </Match>
      <Match when={props.mark === "running"}>
        <Spinner label="Running" />
      </Match>
      <Match when={props.mark === "unread"}>
        <span class="unread">
          <Icon name="bubble.left.fill" />
        </span>
      </Match>
      <Match when={props.mark === "background"}>
        <Icon name="clock" />
      </Match>
      <Match when={props.mark === "age"}>
        <span class="age">{shortAge(props.createdAt, props.now)}</span>
      </Match>
    </Switch>
  );
}

// SessionRow is a session's row: its title, a step further in for each
// session above it, the chevron that opens and closes its family when it has
// one, and its mark. A child's title is a size smaller than its parent's. A
// click anywhere on the row but the chevron selects the session.
function SessionRow(props: {
  entry: SidebarEntry;
  selected: boolean;
  open: boolean;
  now: number;
  reducedMotion: boolean;
  onSelect(): void;
  onToggle(): void;
  onMenu(at: MenuAt): void;
}) {
  const ox = useOx();
  const id = createUniqueId();
  const stored = () => ox.session(props.entry.session.id);
  const unread = () => ox.unread(props.entry.session.id);
  const mark = createMemo(() => sessionMark(props.entry.session, unread()));
  // content-visibility skips the row outside the scrollport. Don't run its
  // shimmer while the browser skips it: Web Animations still tick then.
  const [rendered, setRendered] = createSignal(false);
  const label = () => {
    const session = stored();
    return session ? ox.label(session) : "";
  };
  const menu = createMenuOpener((at) => props.onMenu(at));
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: WAI-ARIA 1.2 gives listitem aria-level, the session's depth in the tree.
    <li
      aria-level={props.entry.depth + 1}
      aria-hidden={props.entry.visible ? undefined : "true"}
      inert={!props.entry.visible}
      class={{
        row: true,
        concealed: !props.entry.visible,
        selected: props.selected,
        child: props.entry.depth > 0,
        strong: props.entry.session.pinned || callsForUser(mark()),
      }}
      style={{ "--depth": props.entry.depth }}
      onContentVisibilityAutoStateChange={(event) => setRendered(!event.skipped)}
      onClick={(event) => {
        if (menu.pressed()) return;
        if (event.target instanceof Element && !event.target.closest("button")) props.onSelect();
      }}
      onContextMenu={menu.onContextMenu}
      onPointerDown={menu.onPointerDown}
      onPointerMove={menu.onPointerMove}
      onPointerUp={menu.onPointerUp}
      onPointerCancel={menu.onPointerCancel}
    >
      <button
        type="button"
        class="open"
        aria-current={props.selected ? "page" : undefined}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-status`}
        onClick={() => {
          if (!menu.pressed()) props.onSelect();
        }}
      >
        <Title
          id={`${id}-title`}
          text={label()}
          shimmer={callsForUser(mark()) && props.entry.visible && rendered() && !props.reducedMotion}
        />
      </button>
      <Show when={props.entry.hasChildren}>
        <button
          type="button"
          class="family"
          aria-label={props.open ? "Hide Child Sessions" : "Show Child Sessions"}
          aria-expanded={props.open ? "true" : "false"}
          onClick={() => {
            if (!menu.pressed()) props.onToggle();
          }}
        >
          <Icon name="chevron.right" />
        </button>
      </Show>
      <span class="mark" aria-hidden="true">
        <Mark mark={mark()} createdAt={stored()?.createdAt ?? props.now} now={props.now} />
      </span>
      <span id={`${id}-status`} hidden>
        {sessionStatus(props.entry.session, unread())}
      </span>
    </li>
  );
}

// DraftRow is a new-session draft's row: the first line of its prompt in line
// with the session titles, and the draft icon, as Mail marks its Drafts
// mailbox, in the column of session marks.
function DraftRow(props: {
  label: string;
  selected: boolean;
  visible: boolean;
  onSelect(): void;
  onMenu(at: MenuAt): void;
}) {
  const id = createUniqueId();
  const menu = createMenuOpener((at) => props.onMenu(at));
  return (
    <li
      class={{ row: true, draft: true, selected: props.selected, concealed: !props.visible }}
      aria-hidden={props.visible ? undefined : "true"}
      inert={!props.visible}
      style={{ "--depth": 0 }}
      onClick={(event) => {
        if (menu.pressed()) return;
        if (event.target instanceof Element && !event.target.closest("button")) props.onSelect();
      }}
      onContextMenu={menu.onContextMenu}
      onPointerDown={menu.onPointerDown}
      onPointerMove={menu.onPointerMove}
      onPointerUp={menu.onPointerUp}
      onPointerCancel={menu.onPointerCancel}
    >
      <button
        type="button"
        class="open"
        aria-current={props.selected ? "page" : undefined}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-status`}
        onClick={() => {
          if (!menu.pressed()) props.onSelect();
        }}
      >
        <Title id={`${id}-title`} text={props.label} />
      </button>
      <span class="mark" aria-hidden="true">
        <Icon name="doc" />
      </span>
      <span id={`${id}-status`} hidden>
        Draft
      </span>
    </li>
  );
}

// SectionPicker switches the section the sidebar shows, as an icon-only
// segmented control.
export function SectionPicker() {
  const ox = useOx();
  const name = createUniqueId();
  return (
    <div class="sections glass" role="radiogroup" aria-label="Section">
      <For each={sidebarSections}>
        {(section) => (
          <label class="segment" title={sectionTitles[section]}>
            <input
              type="radio"
              name={name}
              aria-label={sectionTitles[section]}
              checked={ox.sidebar.section() === section}
              onChange={() => ox.sidebar.setSection(section)}
            />
            <Icon name={sectionSymbols[section]} />
          </label>
        )}
      </For>
    </div>
  );
}

// SidebarView lists top-level sessions in one of three sections, which a
// segmented control at its top switches between: only the active and pinned
// ones, every workspace's by name, and the archived ones by workspace. Active
// and Workspaces list each workspace's drafts above its sessions. Each
// workspace, draft, and session has a context menu of actions.
export function Sidebar(props: {
  selected?: Selection;
  drafts: Draft[];
  onDiscard(draft: Draft): void;
  onSelect(selection: Selection): void;
  onNewSession(workspaceId: string): void;
  shown: boolean;
}) {
  const ox = useOx();
  const shell = useShell();
  const reducedMotion = createReducedMotion();
  const [menu, setMenu] = createSignal<MenuRequest>();

  // listing is the store's workspaces and sessions with the requests in
  // flight applied.
  const listing = createMemo<Listing>(() =>
    ox.workspaces().map((workspace) => ({
      workspace,
      sessions: ox.sessionsOf(workspace).map((session) => ({
        id: session.id,
        parentId: session.child?.parent_id,
        state: session.state,
        archived: ox.archived(session),
        pinned: ox.pinned(session),
      })),
    })),
  );
  // draftLabelOf is a draft's title in the sidebar, which lists only drafts
  // with a prompt to send or a prompt being created.
  const draftLabelOf = (draft: Draft) => {
    const control = draft.control;
    if (control.sendable()) return draftLabel(control.text());
    const outgoing = control.outgoing();
    return control.creating() && outgoing ? draftLabel(outgoing.text) : undefined;
  };
  const listedDrafts = createMemo(() =>
    props.drafts.filter((d) => draftLabelOf(d) !== undefined).map((d) => ({ id: d.id, workspaceId: d.workspaceId })),
  );
  const groups = createMemo(() => sessionGroups(listing(), listedDrafts()));
  // lists are the groups the section shows with their rows, and order those
  // rows from top to bottom.
  const lists = createMemo(() =>
    groupLists(groups(), ox.sidebar.section(), ox.sidebar.collapsed(), ox.sidebar.openFamilies()),
  );
  const order = createMemo(() => lists().flatMap(listRows));

  // selection is the selected session or draft as a row's item.
  const selection = createMemo<SidebarItem | undefined>(() => {
    const s = props.selected;
    if (s?.kind === "session") return { kind: "session", id: s.id };
    const draft = s && props.drafts.find((d) => d.workspaceId === s.workspaceId);
    return draft && { kind: "draft", id: draft.id };
  });
  const selected = createMemo(() => selectedRow(order(), selection(), ox.sidebar.chosenGroup())?.key);
  const choose = (row: SidebarRow) => {
    ox.sidebar.setChosenGroup(row.group);
    if (row.item.kind === "session") {
      props.onSelect({ kind: "session", id: row.item.id });
      return;
    }
    const id = row.item.id;
    const draft = props.drafts.find((d) => d.id === id);
    if (draft) props.onSelect({ kind: "draft", workspaceId: draft.workspaceId });
  };

  // The shell dispatches keyboard commands only outside modal dialogs.
  onSettled(() =>
    shell.provideStepper((by) => {
      const rows = order();
      const beside = neighbors(
        rows,
        rows.find((row) => row.key === selected()),
      );
      const row = by < 0 ? beside.previous : beside.next;
      if (row) choose(row);
    }),
  );

  // now is the time each row's age counts to, advanced each minute.
  const now = createMemo(() => Math.floor(ox.clock() / 60_000) * 60_000);

  // available is whether the page is connected and nothing on the session is
  // in flight.
  const available = (id: string) => ox.ready() && !ox.busy(id);
  const childrenOf = (session: Session) => {
    const workspace = ox.workspaceOf(session.id);
    return workspace ? ox.sessionsOf(workspace).filter((other) => other.child?.parent_id === session.id) : [];
  };
  // sessionItems are a session's actions: Pin or Unpin, Rename, Archive or
  // Unarchive, and Delete. A child's leave out Pin and Rename.
  const sessionItems = (session: Session): MenuItem[] => {
    const archived = ox.archived(session);
    const parent = session.child && ox.session(session.child.parent_id);
    const topItems: MenuItem[] = session.child
      ? []
      : [
          ox.pinned(session)
            ? {
                label: "Unpin",
                disabled: !available(session.id),
                onChoose: () => shell.run(ox.unpin(session.id)),
              }
            : { label: "Pin", disabled: !available(session.id), onChoose: () => shell.run(ox.pin(session.id)) },
          {
            label: "Rename…",
            disabled: !available(session.id),
            onChoose: () => shell.rename(session),
          },
        ];
    return [
      ...topItems,
      archived
        ? {
            label: "Unarchive",
            disabled: !available(session.id) || (parent !== undefined && ox.archived(parent)),
            onChoose: () => shell.run(ox.unarchive(session.id)),
          }
        : { label: "Archive", disabled: !shell.canArchive(session), onChoose: () => shell.archive(session) },
      {
        label: "Delete…",
        disabled: !available(session.id) || childrenOf(session).length > 0,
        onChoose: () => shell.ask({ kind: "destroy", id: session.id, label: session.label }),
      },
    ];
  };
  const workspaceItems = (id: string): MenuItem[] => {
    const workspace = ox.workspaces().find((w) => w.id === id);
    if (!workspace) return [];
    return [
      {
        label: "New Session…",
        disabled: !ox.ready(),
        onChoose: () => props.onNewSession(id),
      },
      {
        label: "Remove Workspace…",
        disabled: !ox.ready() || ox.workspaceBusy(id) || ox.sessionsOf(workspace).length > 0,
        onChoose: () => shell.ask({ kind: "removeWorkspace", id, name: directoryName(workspace.path) }),
      },
    ];
  };
  // The open menu's label and items, read from the store so they follow it
  // while open; none once its target is gone.
  const openMenu = () => {
    const current = menu();
    if (!current) return;
    const { kind, id } = current.target;
    if (kind === "draft") {
      const draft = props.drafts.find((d) => d.id === id);
      return (
        draft && {
          request: current,
          label: "Draft actions",
          items: [
            { label: "Discard Draft", disabled: draft.control.creating(), onChoose: () => props.onDiscard(draft) },
          ],
        }
      );
    }
    if (kind === "session") {
      const session = ox.session(id);
      return session && { request: current, label: "Session actions", items: sessionItems(session) };
    }
    const items = workspaceItems(id);
    return items.length ? { request: current, label: "Workspace actions", items } : undefined;
  };
  const menuOf = (kind: "session" | "workspace" | "draft", id: string) => (at: MenuAt) =>
    setMenu({ target: { kind, id }, at });

  return (
    <nav aria-label="Sidebar" class="sidebar" hidden={!props.shown}>
      <div class="sidebar-list">
        <For each={lists()} keyed={(list) => list.shown.group}>
          {(list) => (
            <WorkspaceGroup
              list={list()}
              openFamilies={ox.sidebar.openFamilies()}
              drafts={props.drafts}
              draftLabel={draftLabelOf}
              selected={selected()}
              now={now()}
              reducedMotion={reducedMotion()}
              onToggle={() => ox.sidebar.toggleCollapsed(list().shown.group)}
              onToggleFamily={(row) => ox.sidebar.toggleFamily(row.key)}
              onChoose={choose}
              onMenu={menuOf}
            />
          )}
        </For>
        <Show when={ox.listed() && lists().length === 0}>
          <p class="empty">{emptySectionText[ox.sidebar.section()]}</p>
        </Show>
      </div>
      <Show when={!ox.listed()}>
        <NoListing title="Can’t Connect to oxd" />
      </Show>
      {/* Keyed by request, so each opening gets its own popover; a stale
          close leaves a newer request open. */}
      <Show when={openMenu()?.request} keyed>
        {(current) => (
          <Show when={openMenu()}>
            {(open) => (
              <Menu
                at={current.at}
                label={open().label}
                items={open().items}
                onClose={() => setMenu((m) => (m === current ? undefined : m))}
              />
            )}
          </Show>
        )}
      </Show>
    </nav>
  );
}

// WorkspaceGroup is a workspace's group in the shown section: its heading,
// which opens and closes the group from anywhere on it, and while open its
// drafts and session rows. The heading has a chevron while the group lists
// anything, and outside Archived it has the workspace's menu.
function WorkspaceGroup(props: {
  list: GroupList;
  openFamilies: ReadonlySet<string>;
  drafts: Draft[];
  draftLabel(draft: Draft): string | undefined;
  selected?: string;
  now: number;
  reducedMotion: boolean;
  onToggle(): void;
  onToggleFamily(row: SidebarRow): void;
  onChoose(row: SidebarRow): void;
  onMenu(kind: "session" | "workspace" | "draft", id: string): (at: MenuAt) => void;
}) {
  const id = createUniqueId();
  const shown = () => props.list.shown;
  const archived = () => shown().group.startsWith("archived:");
  const empty = () => shown().drafts.length === 0 && shown().sessions.length === 0;
  const name = () => directoryName(shown().workspace.path);
  const heading = createMenuOpener((at) => {
    if (!archived()) props.onMenu("workspace", shown().workspace.id)(at);
  });
  // Keep individual row properties reactive through the projection when the
  // listing changes, rather than invalidating every row's entry object.
  const entries = createProjection(() => props.list.entries, [], { key: "key" });
  const draftRows = () =>
    props.list.drafts.flatMap((row) => {
      const draft = props.drafts.find((d) => d.id === row.item.id);
      const label = draft && props.draftLabel(draft);
      return draft && label !== undefined ? [{ draft, label, row }] : [];
    });
  return (
    <section class="group" aria-labelledby={id}>
      <h2
        id={id}
        class="heading"
        onContextMenu={heading.onContextMenu}
        onPointerDown={heading.onPointerDown}
        onPointerMove={heading.onPointerMove}
        onPointerUp={heading.onPointerUp}
        onPointerCancel={heading.onPointerCancel}
      >
        <Show when={!empty()} fallback={<span class="name">{name()}</span>}>
          <button
            type="button"
            aria-expanded={props.list.open ? "true" : "false"}
            title={shown().workspace.path}
            onClick={() => {
              if (!heading.pressed()) props.onToggle();
            }}
          >
            <span class="name">{name()}</span>
            <span class="chevron" aria-hidden="true">
              <Icon name="chevron.right" />
            </span>
          </button>
        </Show>
      </h2>
      <Show when={!empty()}>
        <ul>
          <For each={draftRows()} keyed={(d) => d.row.key}>
            {(d) => (
              <DraftRow
                label={d().label}
                visible={props.list.open}
                selected={props.selected === d().row.key}
                onSelect={() => props.onChoose(d().row)}
                onMenu={props.onMenu("draft", d().draft.id)}
              />
            )}
          </For>
          <For each={entries} keyed={(e) => e.row.key}>
            {(entry) => (
              <SessionRow
                entry={entry()}
                selected={props.selected === entry().row.key}
                open={props.openFamilies.has(entry().row.key)}
                now={props.now}
                reducedMotion={props.reducedMotion}
                onSelect={() => props.onChoose(entry().row)}
                onToggle={() => props.onToggleFamily(entry().row)}
                onMenu={props.onMenu("session", entry().session.id)}
              />
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
