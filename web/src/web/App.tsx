import {
  Archive,
  ChevronLeft,
  Ellipsis,
  Folder,
  FolderPlus,
  Split,
  SquareTerminal,
  LoaderCircle,
  MessagesSquare,
  PanelLeft,
  Search,
  SearchX,
  Settings,
  TriangleAlert,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { SessionId } from "./session";
import styles from "./App.module.css";
import { Button, HeaderButtons, IconButton } from "./Button";
import { ChangesPanel } from "./Changes";
import { DraftDetail, SessionDetail } from "./Detail";
import { AppDialog } from "./Dialog";
import { EmptyState } from "./EmptyState";
import { isImage, isMarkdown, nameOf, parentOf, relative } from "./files";
import { FileView, PreviewToggle, showsSource, WrapToggle } from "./FileView";
import { useFindKeys } from "./FindBar";
import type { Lines } from "./references";
import { FilesPanel } from "./FileTree";
import {
  familyWorks,
  folderName,
  placeName,
  type Section,
  sessionTitle,
} from "./groups";
import { panelWidths } from "./layout";
import { Menu } from "./Menu";
import { ProcessesPanel, useSessionProcessCount } from "./Processes";
import { unmergedText } from "./repositories";
import { ResizeHandle } from "./ResizeHandle";
import { type Panel, panels as panelOrder } from "./route";
import { Segments } from "./Segments";
import { useSessionActions } from "./sessionActions";
import {
  onSearchKey,
  SearchField,
  SearchResults,
  useSearchKey,
} from "./SessionSearch";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { type State, store, usePlace, useStore } from "./store";
import { TabArea } from "./TabArea";

/** The title over the detail: what it shows. */
function titleOf({ route, server, drafts }: State) {
  if (route.kind === "session") {
    const session = server?.sessions.get(route.id);
    return session ? sessionTitle(session) : "Ox";
  }
  if (route.kind === "draft")
    return drafts.has(route.id) ? "New Session" : "Ox";
  return "Ox";
}

/** The detail's content for the current route. */
function Main() {
  const route = useStore((state) => state.route);
  // Not the whole server state, which changes with every streamed chunk.
  const sessions = useStore((state) => state.server?.sessions);
  const workspaces = useStore((state) => state.server?.workspaces);
  const draft = useStore((state) =>
    state.route.kind === "draft" ? state.drafts.get(state.route.id) : undefined,
  );
  if (!sessions || !workspaces) return null;
  if (route.kind === "draft" && draft) {
    // Keyed, so a menu open on one draft never acts on the next.
    return <DraftDetail key={draft.id} draft={draft} />;
  }
  if (route.kind === "session" && sessions.has(route.id)) {
    // Keyed, so files picked for one session never go to the next.
    return (
      <TabArea key={route.id} session={route.id}>
        <SessionDetail id={route.id} />
      </TabArea>
    );
  }
  if (route.kind === "session") {
    return (
      <EmptyState
        icon={SearchX}
        title="Session Not Found"
        description="Ox has no such session."
      />
    );
  }
  if (workspaces.length === 0) {
    return (
      <EmptyState
        icon={FolderPlus}
        title="Add a Workspace"
        description="A workspace is a folder that sessions run in."
      >
        <Button variant="prominent" onClick={() => store.showAddWorkspace()}>
          Add Workspace
        </Button>
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={MessagesSquare}
      title="No Session Selected"
      description="Choose a session, or start one beside a workspace."
    />
  );
}

/** The branch checked out at `cwd`, if it is in a repository. */
function Branch({ cwd }: { cwd: string }) {
  const place = usePlace(cwd);
  if (!place) return null;
  const { head, unmerged } = place.checkout;
  return (
    <p
      className={styles.branch}
      title={unmerged > 0 ? `${head}, ${unmergedText(place)}` : head}
    >
      <Split aria-label="Branch" />
      <span>{head}</span>
    </p>
  );
}

/** Where session `id` works. */
function SessionLocation({ id }: { id: SessionId }) {
  const sessions = useStore((state) => state.server?.sessions);
  const workspaces = useStore((state) => state.server?.workspaces);
  const session = sessions?.get(id);
  if (!sessions || !workspaces || !session) return null;
  const { cwd } = session;
  return (
    <>
      <p className={styles.place} title={cwd}>
        {placeName(session, sessions, workspaces)}
      </p>
      <Branch cwd={cwd} />
    </>
  );
}

/**
 * Over a session: why its agent ended, if it ended badly, unless the
 * transcript ends by saying why its turn failed.
 */
function Failure() {
  const failure = useStore(({ route, server }) => {
    if (route.kind !== "session" || !server) return null;
    const { watched } = server;
    const told =
      watched?.id === route.id && watched.entries.at(-1)?.kind === "error";
    return told ? null : server.sessions.get(route.id)?.failure;
  });
  if (!failure) return null;
  return (
    <p role="status" className={`${styles.status} ${styles.unavailable}`}>
      <TriangleAlert aria-hidden />
      <span>{failure}</span>
    </p>
  );
}

/**
 * Session `id`'s header buttons. Mount them only while the session is
 * listed, keyed by session, so a menu open lasts no longer than its session
 * and never acts on the one shown after it.
 */
function SessionButtons({ id }: { id: SessionId }) {
  const phone = useStore((state) => state.onePane);
  const shown = useStore((state) => state.panel);
  const count = useSessionProcessCount(id);
  const working = useStore(
    ({ server }) => server !== null && familyWorks(server.sessions, id),
  );
  const menu = useId();
  const actions = useSessionActions(id, working);
  const buttons = panelOrder.map((panel) => ({
    id: panel,
    label: panels[panel].name,
    icon: panels[panel].icon,
    badge: panel === "processes" ? count : 0,
    onSelect: () => store.togglePanel(id, panel),
  }));
  // An iPhone shows its keyboard only for a field focused during the tap.
  const find = () => flushSync(() => store.startFind(id, null));
  return (
    <HeaderButtons>
      {!phone &&
        buttons.map(({ id, label, icon, badge, onSelect }) => (
          <IconButton
            key={id}
            icon={icon}
            label={badge ? `${label}, ${badge} running` : label}
            badge={badge}
            aria-pressed={shown === id}
            onClick={onSelect}
          />
        ))}
      <IconButton
        icon={Ellipsis}
        label={
          phone && count ? `Session, Processes, ${count} running` : "Session"
        }
        badge={phone ? count : 0}
        aria-haspopup="menu"
        popoverTarget={menu}
      />
      <Menu
        id={menu}
        label="Session"
        align="end"
        items={
          phone
            ? [
                ...buttons,
                { id: "find", label: "Find", icon: Search, onSelect: find },
                { id: "divider", separator: true },
                ...actions,
              ]
            : actions
        }
      />
    </HeaderButtons>
  );
}

/** The parts of the session list, in the order the header shows them. */
const sections = [
  { value: "active", label: "Active", icon: Zap },
  { value: "workspaces", label: "Workspaces", icon: Folder },
  { value: "archived", label: "Archived", icon: Archive },
] as const;

const panels = {
  files: { name: "Files", icon: Folder, Content: FilesPanel },
  changes: { name: "Changes", icon: Split, Content: ChangesPanel },
  processes: {
    name: "Processes",
    icon: SquareTerminal,
    Content: ProcessesPanel,
  },
} as const;

/** The branch session `id` is on, under a phone's heading for its changes. */
function SessionBranch({ id }: { id: SessionId }) {
  const cwd = useStore((state) => state.server?.sessions.get(id)?.cwd);
  const place = usePlace(cwd ?? "");
  return place && <p className={styles.subtitle}>{place.checkout.head}</p>;
}

/** The header of a panel or page, with a phone's button to what it is over. */
function PageHeader({
  back,
  title,
  action,
  children,
}: {
  /** What the page is over. */
  back: string;
  title: string;
  /** A button for what the page shows. */
  action?: ReactNode;
  /** What goes under the title. */
  children: ReactNode;
}) {
  return (
    <header className={styles.header}>
      <HeaderButtons className={styles.back}>
        <IconButton
          icon={ChevronLeft}
          label={back}
          onClick={() => store.leavePanel()}
        />
      </HeaderButtons>
      <div className={styles.heading}>
        <h2 className={styles.title}>{title}</h2>
        {children}
      </div>
      {action && <HeaderButtons>{action}</HeaderButtons>}
    </header>
  );
}

/**
 * A phone's page of the file at `path`, at `lines` if there are some, over what
 * it opened from in session `id`.
 */
function FilePage({
  id,
  path,
  lines,
}: {
  id: SessionId;
  path: string;
  lines: Lines | null;
}) {
  const cwd = useStore((state) => state.server?.sessions.get(id)?.cwd) ?? "";
  const folder = parentOf(path);
  const [asSource, setAsSource] = useState(lines !== null);
  // An iPhone shows its keyboard only for a field focused during the tap.
  const find = () =>
    flushSync(() => {
      setAsSource(true);
      store.startFind(id, path);
    });
  return (
    <section aria-label={nameOf(path)} className={styles.page}>
      <PageHeader
        back="Back"
        title={nameOf(path)}
        action={
          <>
            {isMarkdown(path) && (
              <PreviewToggle
                asSource={asSource}
                onClick={() => setAsSource(!asSource)}
              />
            )}
            {showsSource(path, asSource) && <WrapToggle />}
            {!isImage(path) && (
              <IconButton icon={Search} label="Find" onClick={find} />
            )}
          </>
        }
      >
        <p className={styles.subtitle}>
          <bdi>{folder === cwd ? folderName(cwd) : relative(folder, cwd)}</bdi>
        </p>
      </PageHeader>
      <FileView path={path} shown asSource={asSource} lines={lines} />
    </section>
  );
}

/** What shows beside a session's transcript, or on a phone over it. */
function SidePanel({
  id,
  session,
  panel,
  title,
}: {
  id: string;
  session: SessionId;
  panel: Panel;
  /** The session's title. */
  title: string;
}) {
  const width = useStore((state) => state[panelWidths[panel]]);
  const { name, Content } = panels[panel];
  return (
    <aside
      id={id}
      aria-label={name}
      className={styles.panel}
      data-panel={panel}
      style={{ width: width ?? undefined }}
    >
      <PageHeader back="Transcript" title={name}>
        {panel === "changes" ? (
          <SessionBranch id={session} />
        ) : (
          <p className={styles.subtitle}>{title}</p>
        )}
      </PageHeader>
      <div className={styles.panelContent}>
        {/* Keyed, so what is open on one session stays with it. */}
        <Content key={session} id={session} />
      </div>
    </aside>
  );
}

export function App() {
  useEffect(() => store.start(), []);
  const link = useStore((state) => state.link);
  const title = useStore(titleOf);
  const route = useStore((state) => state.route.kind);
  const dialog = useStore((state) => state.dialog);
  const settings = useStore((state) => state.settings);
  const agents = useStore((state) => state.server?.agents);
  const shown = useStore((state) => state.sidebarShown);
  const width = useStore((state) => state.sidebarWidth);
  const beside = useStore((state) => state.panel);
  /** The session shown, while it is listed. */
  const sessionId = useStore((state) =>
    state.route.kind === "session" && state.server?.sessions.has(state.route.id)
      ? state.route.id
      : null,
  );
  /** The panel a phone shows as a page, over the transcript. */
  const page = useStore(({ route }) =>
    route.kind === "session" ? (route.panel ?? null) : null,
  );
  /** The file a phone shows as a page, over its session's files. */
  const file = useStore(({ route, onePane }) =>
    onePane && "file" in route ? route : null,
  );
  const panel = page ?? beside;
  const [section, setSection] = useState<Section>("workspaces");
  const phone = useStore((state) => state.onePane);
  const searching = useStore((state) => state.search !== null);
  const searchField = useRef<HTMLInputElement>(null);
  useSearchKey(searchField);
  useFindKeys();
  const sidebarId = useId();
  const panelId = useId();
  useEffect(() => {
    document.title = title === "Ox" ? title : `${title} – Ox`;
  }, [title]);
  return (
    <div
      className={styles.window}
      data-route={route}
      data-page={sessionId !== null && page !== null}
      data-file={sessionId !== null && file !== null}
    >
      <div className={styles.corner}>
        <IconButton
          icon={PanelLeft}
          label={shown ? "Hide Sidebar" : "Show Sidebar"}
          aria-controls={sidebarId}
          aria-expanded={shown}
          onClick={() => store.toggleSidebar()}
        />
      </div>
      <aside
        id={sidebarId}
        aria-label="Sidebar"
        hidden={!shown}
        className={styles.sidebar}
        style={{ width: width ?? undefined }}
        onKeyDown={searching ? onSearchKey : undefined}
      >
        {!(phone && searching) && (
          <header className={styles.sidebarHeader}>
            <Segments
              label="Section"
              segments={sections}
              value={searching ? null : section}
              onChange={(section) => {
                setSection(section);
                store.endSearch();
              }}
              className={styles.sections}
            />
            <HeaderButtons>
              {phone && (
                <IconButton
                  icon={Search}
                  label="Search"
                  onClick={() => {
                    // An iPhone shows its keyboard only for a field focused
                    // during the tap.
                    flushSync(() => store.searchFor(""));
                    searchField.current?.focus();
                  }}
                />
              )}
              <IconButton
                icon={Settings}
                label="Settings"
                disabled={link !== "open"}
                onClick={() => store.showSettings()}
              />
              <IconButton
                icon={FolderPlus}
                label="Add Workspace"
                onClick={() => store.showAddWorkspace()}
              />
            </HeaderButtons>
          </header>
        )}
        {(!phone || searching) && <SearchField ref={searchField} />}
        <nav aria-label="Sessions" className={styles.sessions}>
          {searching ? <SearchResults /> : <Sidebar section={section} />}
        </nav>
      </aside>
      {shown && (
        <ResizeHandle
          label="Resize Sidebar"
          controls={sidebarId}
          onResize={(width) => store.setSidebarWidth(width)}
        />
      )}
      <main className={styles.detail}>
        <header className={styles.header}>
          <HeaderButtons className={styles.back}>
            <IconButton
              icon={ChevronLeft}
              label="Sessions"
              onClick={() => store.navigate({ kind: "none" })}
            />
          </HeaderButtons>
          <div className={styles.heading}>
            <h1 className={styles.title}>{title}</h1>
            {sessionId !== null && <SessionLocation id={sessionId} />}
          </div>
          {sessionId !== null && (
            <SessionButtons key={sessionId} id={sessionId} />
          )}
        </header>
        {link === "open" ? (
          <Failure />
        ) : (
          <p role="status" className={styles.status}>
            <LoaderCircle aria-hidden className="spin" />
            Connecting…
          </p>
        )}
        <Main />
      </main>
      {sessionId !== null && panel !== null && (
        <>
          <ResizeHandle
            label={`Resize ${panels[panel].name}`}
            controls={panelId}
            side="end"
            onResize={(width) => store.setPanelWidth(panel, width)}
          />
          <SidePanel
            id={panelId}
            session={sessionId}
            panel={panel}
            title={title}
          />
        </>
      )}
      {sessionId !== null && file !== null && (
        <FilePage
          key={file.file}
          id={sessionId}
          path={file.file}
          lines={file.lines ?? null}
        />
      )}
      {settings && agents && (
        <SettingsDialog settings={settings} agents={agents} />
      )}
      {dialog && <AppDialog key={dialog.kind} dialog={dialog} />}
    </div>
  );
}
