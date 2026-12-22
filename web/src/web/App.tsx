import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  FolderPlus,
  LoaderCircle,
  MessagesSquare,
  PanelLeft,
  Power,
  SearchX,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId } from "react";
import type { SessionId } from "./session";
import styles from "./App.module.css";
import { Button, IconButton } from "./Button";
import { DraftDetail, SessionDetail } from "./Detail";
import { AppDialog } from "./Dialog";
import { EmptyState } from "./EmptyState";
import { draftTitle, sessionTitle } from "./groups";
import { Menu } from "./Menu";
import { agentOf, draftAgent } from "./model";
import { ProcessesPanel, ProcessesToggle } from "./Processes";
import { ResizeHandle } from "./ResizeHandle";
import { Sidebar } from "./Sidebar";
import { type State, store, useStore } from "./store";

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
  return "Ur";
}

/** The detail's content for the current route. */
function Main() {
  const route = useStore((state) => state.route);
  // Not the whole server state, which changes with every streamed chunk.
  const agents = useStore((state) => state.server?.agents);
  const sessions = useStore((state) => state.server?.sessions);
  const workspaces = useStore((state) => state.server?.workspaces);
  const draft = useStore((state) =>
    state.route.kind === "draft" ? state.drafts.get(state.route.id) : undefined,
  );
  if (!agents || !sessions || !workspaces) return null;
  if (route.kind === "draft" && draft) {
    // Keyed, so a menu open on one draft never acts on the next.
    return <DraftDetail key={draft.id} draft={draft} />;
  }
  if (route.kind === "session" && sessions.has(route.id)) {
    return <SessionDetail id={route.id} />;
  }
  const down = agents.find(({ status }) => status.state === "unavailable");
  if (down?.status.state === "unavailable") {
    return (
      <EmptyState
        icon={TriangleAlert}
        title={`${down.name} Unavailable`}
        description={down.status.message}
      >
        <Button onClick={() => void store.restartAgent(down.id)}>
          Restart
        </Button>
      </EmptyState>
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
 * Over a session or draft, which would otherwise hide it: why its agent is
 * unavailable, and the way to start it again, or why its process ended.
 * Elsewhere the detail says so itself.
 */
function AgentStatus() {
  const agent = useStore(({ route, server, drafts }) => {
    if (route.kind === "session") {
      const session = server?.sessions.get(route.id);
      return session && agentOf(server?.agents, session.agent);
    }
    const draft = route.kind === "draft" ? drafts.get(route.id) : undefined;
    return draft && draftAgent(draft, server?.agents);
  });
  const failure = useStore(({ route, server }) =>
    route.kind === "session" ? server?.sessions.get(route.id)?.failure : null,
  );
  if (failure) {
    return (
      <p role="status" className={`${styles.status} ${styles.unavailable}`}>
        <TriangleAlert aria-hidden />
        <span title={failure}>{failure}</span>
      </p>
    );
  }
  if (agent?.status.state !== "unavailable") return null;
  const { message } = agent.status;
  return (
    <p role="status" className={`${styles.status} ${styles.unavailable}`}>
      <TriangleAlert aria-hidden />
      <span title={message}>{message}</span>
      <Button onClick={() => void store.restartAgent(agent.id)}>Restart</Button>
    </p>
  );
}

/**
 * Session `id`'s menu, in the header. Mount it only while the session is
 * listed, keyed by session, so a menu open lasts no longer than its session
 * and never acts on the one shown after it.
 */
function SessionMenu({ id }: { id: SessionId }) {
  const phase = useStore((state) => state.server?.sessions.get(id)?.phase);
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
          {
            id: "close",
            label: "Close Session",
            icon: Power,
            onSelect:
              phase === "ready" || phase === "running"
                ? () => void store.stop(id)
                : undefined,
          },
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

export function App() {
  useEffect(() => store.start(), []);
  const link = useStore((state) => state.link);
  const title = useStore(titleOf);
  const dialog = useStore((state) => state.dialog);
  const shown = useStore((state) => state.sidebarShown);
  const width = useStore((state) => state.sidebarWidth);
  const processesShown = useStore((state) => state.processesShown);
  const processesWidth = useStore((state) => state.processesWidth);
  /** The session shown, while it is listed. */
  const sessionId = useStore((state) =>
    state.route.kind === "session" && state.server?.sessions.has(state.route.id)
      ? state.route.id
      : null,
  );
  const sidebarId = useId();
  const processesId = useId();
  useEffect(() => {
    document.title = title === "Ur" ? title : `${title} – Ur`;
  }, [title]);
  return (
    <div className={styles.window}>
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
          <IconButton
            icon={FolderPlus}
            label="Add Workspace"
            onClick={() => store.showAddWorkspace()}
          />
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
          <h1 className={styles.title}>{title}</h1>
          {sessionId !== null && (
            <>
              <ProcessesToggle id={sessionId} />
              <SessionMenu key={sessionId} id={sessionId} />
            </>
          )}
        </header>
        {link === "stopped" ? (
          // Nothing reconnects this page, so it says what will.
          <p role="status" className={styles.status}>
            <TriangleAlert aria-hidden />
            Ur was updated. Reload to continue.
          </p>
        ) : link === "open" ? (
          <AgentStatus />
        ) : (
          <p role="status" className={styles.status}>
            <LoaderCircle aria-hidden className="spin" />
            Connecting…
          </p>
        )}
        <Main />
      </main>
      {sessionId !== null && processesShown && (
        <>
          <ResizeHandle
            label="Resize Processes"
            controls={processesId}
            side="end"
            onResize={(width) => store.setProcessesWidth(width)}
          />
          <aside
            id={processesId}
            aria-label="Processes"
            className={styles.processes}
            style={{ width: processesWidth ?? undefined }}
          >
            <header className={styles.header}>
              <h2 className={styles.title}>Processes</h2>
            </header>
            <div className={styles.processList}>
              {/* Keyed, so what is open on one session stays with it. */}
              <ProcessesPanel key={sessionId} id={sessionId} />
            </div>
          </aside>
        </>
      )}
      {dialog && <AppDialog key={dialog.kind} dialog={dialog} />}
    </div>
  );
}
