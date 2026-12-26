import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  Ellipsis,
  FolderPlus,
  GitBranch,
  LoaderCircle,
  MessagesSquare,
  PanelLeft,
  SearchX,
  Settings,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId } from "react";
import type { SessionId } from "./session";
import styles from "./App.module.css";
import { Button, HeaderButtons, IconButton } from "./Button";
import { Changes, ChangesPanel, ChangesToggle } from "./Changes";
import { DraftDetail, SessionDetail } from "./Detail";
import { AppDialog } from "./Dialog";
import { EmptyState } from "./EmptyState";
import { draftTitle, folderName, placeName, sessionTitle } from "./groups";
import { Menu } from "./Menu";
import { ProcessesPanel, ProcessesToggle } from "./Processes";
import { unmergedText } from "./repositories";
import { ResetBanner } from "./ResetBanner";
import { ResizeHandle } from "./ResizeHandle";
import type { Panel } from "./route";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { type State, store, usePlace, useStore } from "./store";

/** The title over the detail: what it shows. */
function titleOf({ route, server, drafts }: State) {
  if (route.kind === "session") {
    const session = server?.sessions.get(route.id);
    return session ? sessionTitle(session) : "Ur";
  }
  if (route.kind === "draft") {
    const draft = drafts.get(route.id);
    return draft ? draftTitle(draft) : "Ur";
  }
  if (route.kind === "checkout") return folderName(route.id);
  return "Ur";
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
    return <SessionDetail key={route.id} id={route.id} />;
  }
  if (route.kind === "checkout") {
    return (
      <div className={styles.checkout}>
        <Changes path={route.id} />
      </div>
    );
  }
  if (route.kind === "session") {
    return (
      <EmptyState
        icon={SearchX}
        title="Session Not Found"
        description="Ur has no such session."
      />
    );
  }
  if (workspaces.length === 0 && sessions.size === 0) {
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

/**
 * Where the detail's session or checkout is: on a phone `short`, or else its
 * path, and otherwise its branch, and its name if the session moved.
 */
function Location({
  cwd,
  moved,
  short,
}: {
  cwd: string;
  moved: boolean;
  short?: string;
}) {
  const place = usePlace(cwd);
  return (
    <div className={styles.location}>
      {place && (
        <p
          className={styles.branch}
          title={
            place.checkout.unmerged > 0
              ? `${place.checkout.head}, ${unmergedText(place)}`
              : place.checkout.head
          }
        >
          <GitBranch aria-label="Branch" />
          <span>{place.checkout.head}</span>
        </p>
      )}
      <p className={styles.directory} data-moved={moved} title={cwd}>
        <span className={styles.folder}>in {folderName(cwd)}</span>
        <bdi className={styles.path}>{short ?? cwd}</bdi>
      </p>
    </div>
  );
}

/** Where session `id` works. */
function SessionLocation({ id }: { id: SessionId }) {
  const sessions = useStore((state) => state.server?.sessions);
  const session = sessions?.get(id);
  if (!sessions || !session) return null;
  const { cwd, origin } = session;
  const short = placeName(session, sessions);
  return <Location cwd={cwd} moved={cwd !== origin} short={short} />;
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
 * Session `id`'s menu, in the header. Mount it only while the session is
 * listed, keyed by session, so a menu open lasts no longer than its session
 * and never acts on the one shown after it.
 */
function SessionMenu({ id }: { id: SessionId }) {
  const archived = useStore(
    (state) => state.server?.sessions.get(id)?.archived ?? false,
  );
  const linked = useStore((state) => state.link === "open");
  const menu = useId();
  return (
    <>
      <IconButton
        icon={Ellipsis}
        label="Session"
        aria-haspopup="menu"
        popoverTarget={menu}
      />
      <Menu
        id={menu}
        label="Session"
        align="end"
        items={[
          archived
            ? {
                id: "unarchive",
                label: "Unarchive",
                icon: ArchiveRestore,
                onSelect: linked ? () => void store.unarchive(id) : undefined,
              }
            : {
                id: "archive",
                label: "Archive",
                icon: Archive,
                // The server says what keeps a family from archiving.
                onSelect: linked ? () => void store.archive(id) : undefined,
              },
        ]}
      />
    </>
  );
}

const panels = {
  processes: { name: "Processes", Content: ProcessesPanel },
  changes: { name: "Changes", Content: ChangesPanel },
} as const;

/** The branch session `id` is on, under a phone's heading for its changes. */
function SessionBranch({ id }: { id: SessionId }) {
  const cwd = useStore((state) => state.server?.sessions.get(id)?.cwd);
  const place = usePlace(cwd ?? "");
  return place && <p className={styles.subtitle}>{place.checkout.head}</p>;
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
  const width = useStore((state) =>
    panel === "changes" ? state.changesWidth : state.processesWidth,
  );
  const { name, Content } = panels[panel];
  return (
    <aside
      id={id}
      aria-label={name}
      className={styles.panel}
      data-panel={panel}
      style={{ width: width ?? undefined }}
    >
      <header className={styles.header}>
        <HeaderButtons className={styles.back}>
          <IconButton
            icon={ChevronLeft}
            label="Transcript"
            onClick={() => store.leavePanel()}
          />
        </HeaderButtons>
        <div className={styles.heading}>
          <h2 className={styles.title}>{name}</h2>
          {panel === "changes" ? (
            <SessionBranch id={session} />
          ) : (
            <p className={styles.subtitle}>{title}</p>
          )}
        </div>
      </header>
      <div className={styles.panelContent}>
        {/* Keyed, so what is open on one session stays with it. */}
        <Content key={session} id={session} />
      </div>
    </aside>
  );
}

export function App() {
  return (
    <div className={styles.app}>
      <ResetBanner />
      <Window />
    </div>
  );
}

function Window() {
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
  const checkout = useStore(({ route }) =>
    route.kind === "checkout" ? route.id : null,
  );
  const panel = page ?? beside;
  const sidebarId = useId();
  const panelId = useId();
  useEffect(() => {
    document.title = title === "Ur" ? title : `${title} – Ur`;
  }, [title]);
  return (
    <div
      className={styles.window}
      data-route={route}
      data-page={sessionId !== null && page !== null}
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
      >
        <header className={styles.sidebarHeader}>
          <HeaderButtons>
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
        <nav aria-label="Sessions" className={styles.sessions}>
          <Sidebar />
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
            {checkout !== null && <Location cwd={checkout} moved={false} />}
          </div>
          {sessionId !== null && (
            <HeaderButtons>
              <ChangesToggle id={sessionId} />
              <ProcessesToggle id={sessionId} />
              <SessionMenu key={sessionId} id={sessionId} />
            </HeaderButtons>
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
      {settings && agents && (
        <SettingsDialog settings={settings} agents={agents} />
      )}
      {dialog && <AppDialog key={dialog.kind} dialog={dialog} />}
    </div>
  );
}
