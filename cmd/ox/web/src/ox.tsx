import {
  createContext,
  createSignal,
  createStore,
  flush,
  onSettled,
  type ParentProps,
  reconcile,
  useContext,
} from "solid-js";
import { type Connection, connect, Disconnected, type Rpc, RpcError } from "./connection";
import {
  type Child,
  type Defaults,
  type Harness,
  type Methods,
  type Notification,
  notFound,
  type Option,
  type SessionState,
} from "./protocol";
import { createSessionControl, type SessionControl } from "./sessionControl";
import { apply, type SessionSnapshot, settingsOf, snapshotOf } from "./snapshot";

// StoredWorkspace and StoredSession are oxd's session list as the page holds
// it: sessions by ID, and each workspace's session IDs in oxd's order. Views
// read the list through createOx's projections, which show the requests the
// page has in flight, so they receive Workspace and Session, which leave out
// the raw membership and the archived and pinned flags.
type StoredWorkspace = { id: string; path: string; sessions: string[] };

type StoredSession = {
  id: string;
  workspaceId: string;
  harness: string;
  // directory is where the session's harness runs.
  directory: string;
  // worktree is the root of the git worktree the session was created in.
  worktree?: string;
  child?: Child;
  // label is the session's label, as oxd lists and announces it.
  label: string;
  archived: boolean;
  // pinned is set only for a top-level session.
  pinned: boolean;
  // state is the state oxd last published for the session, which the page
  // follows whether or not the session is loaded. Only the session the page
  // shows has a snapshot.
  state: SessionState;
  // unread is the history position of the latest turn the user has not
  // read, absent when the session is read.
  unread?: number;
  load:
    | { kind: "unloaded"; snapshot?: undefined }
    // failure is the last failed request for the snapshot, which the page
    // repeats until it is answered.
    | { kind: "loading"; snapshot?: SessionSnapshot; failure?: string }
    | { kind: "live"; snapshot: SessionSnapshot };
};

export type Workspace = Omit<StoredWorkspace, "sessions">;

export type Session = Omit<StoredSession, "archived" | "pinned">;

type Store = {
  harnesses: Record<string, Harness>;
  permission_modes: Option[];
  defaults?: Defaults;
  workspaces: StoredWorkspace[];
  sessions: Record<string, StoredSession>;
};

// directoryName is the name of a directory.
export const directoryName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path;

// ListRequest is a session list request the page has in flight for a session.
type ListRequest = "archive" | "unarchive" | "destroy" | "pin" | "unpin" | "rename";

function createOx() {
  const [state, setStore] = createStore<Store>({
    harnesses: {},
    permission_modes: [],
    workspaces: [],
    sessions: {},
  });
  // listing holds the session list's requests in flight, at most one for each
  // session or workspace, until each settles.
  const [listing, setListing] = createStore<{
    sessions: Record<string, ListRequest>;
    workspaces: Record<string, "remove">;
  }>({ sessions: {}, workspaces: {} });
  const [error, setError] = createSignal<Error>();
  const controls = new Map<string, SessionControl>();
  // live is the stream whose reload has installed the catalog and workspace
  // list, and holds that stream's rpc.
  const [live, setLive] = createSignal<{ rpc: Rpc }>();
  const ready = () => live() !== undefined;
  // listed is whether oxd's session list has arrived since the page loaded.
  const [listed, setListed] = createSignal(false);
  let connection!: Connection;

  const stored = (id: string): StoredSession | undefined => state.sessions[id];
  const storedWorkspace = (id: string) => state.workspaces.find((w) => w.id === id);
  const workspaceOf = (id: string): Workspace | undefined => {
    const session = stored(id);
    return session && storedWorkspace(session.workspaceId);
  };
  const storedSessionsOf = (workspaceId: string) =>
    (storedWorkspace(workspaceId)?.sessions ?? []).flatMap((id) => stored(id) ?? []);
  // lineOf is a session and its ancestors, nearest first.
  function* lineOf(session: StoredSession | undefined) {
    for (let s = session; s; s = s.child && stored(s.child.parent_id)) yield s;
  }

  // The page shows a session list request's result while it is in flight: a
  // session being deleted and a workspace being removed are gone, and a
  // session being archived or unarchived, with every session beneath it,
  // shows as it will be, as does a session being pinned or unpinned.
  const session = (id: string): Session | undefined => (listing.sessions[id] === "destroy" ? undefined : stored(id));
  const workspaces = (): Workspace[] => state.workspaces.filter((w) => listing.workspaces[w.id] === undefined);
  const sessionsOf = (workspace: Workspace): Session[] =>
    storedSessionsOf(workspace.id).filter((s) => listing.sessions[s.id] !== "destroy");
  const archived = (session: Session) => {
    for (const s of lineOf(stored(session.id))) {
      const request = listing.sessions[s.id];
      if (request === "archive") return true;
      if (request === "unarchive") return false;
    }
    return stored(session.id)?.archived ?? false;
  };
  const pinned = (session: Session) => {
    const request = listing.sessions[session.id];
    if (request === "pin") return true;
    if (request === "unpin") return false;
    return stored(session.id)?.pinned ?? false;
  };
  // busy is whether a session or an ancestor has a session list request in
  // flight.
  const busy = (id: string) => [...lineOf(stored(id))].some((s) => listing.sessions[s.id] !== undefined);
  // workspaceBusy is whether any session in a workspace, including one being
  // deleted, has a session list request in flight.
  const workspaceBusy = (id: string) => storedSessionsOf(id).some((s) => busy(s.id));
  // listsWorkspace is whether oxd lists a workspace, whatever the page has in
  // flight.
  const listsWorkspace = (id: string) => storedWorkspace(id) !== undefined;
  // catalog is what oxd offers, the part of the store views read directly.
  const catalog: {
    readonly harnesses: Record<string, Harness>;
    readonly permission_modes: Option[];
    readonly defaults?: Defaults;
  } = state;

  // requestFor marks a session list request for a session in flight until
  // request settles, and returns its promise.
  function requestFor<T>(
    id: string,
    kind: ListRequest,
    request: () => Promise<T> = () => connection.rpc(`session/${kind as "archive"}`, { session_id: id }) as Promise<T>,
  ) {
    setListing((l) => {
      l.sessions[id] = kind;
    });
    return request().finally(() =>
      setListing((l) => {
        delete l.sessions[id];
      }),
    );
  }
  const unarchive = (id: string) => requestFor(id, "unarchive");

  // control returns the page's control of a session, which may not be loaded
  // yet.
  function control(id: string) {
    let c = controls.get(id);
    if (!c) {
      c = createSessionControl(
        id,
        (method, params) => connection.rpc(method, params),
        () => {
          const load = stored(id)?.load;
          return load?.kind === "live" ? load.snapshot : undefined;
        },
        () => stored(id)?.state,
        ready,
        () => busy(id),
        () => unarchive(id),
      );
      controls.set(id, c);
    }
    return c;
  }

  // release forgets the page's control of a session that will never exist.
  const release = (id: string) => controls.delete(id);

  // retry repeats a request each second until it is answered, showing each
  // failure as the page error meanwhile. It returns undefined once the stream
  // its request is sent on ends, which the page reports itself.
  async function retry<T>(request: () => Promise<T>): Promise<T | undefined> {
    let failure: Error | undefined;
    for (;;) {
      try {
        const answer = await request();
        if (failure !== undefined && error() === failure) setError(undefined);
        return answer;
      } catch (e) {
        if (e instanceof Disconnected) return undefined;
        failure = e as Error;
        setError(failure);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  // shown is the session the page shows, which is the only one it loads. Each
  // show makes a new value, and a load ends once its value is no longer shown.
  let shown: { id: string } | undefined;

  // show records the session the page shows and loads it. The session shown
  // before drops its snapshot.
  function show(id: string | undefined) {
    if (id === shown?.id) return;
    const previous = shown;
    shown = id === undefined ? undefined : { id };
    setStore((s) => {
      const old = previous && s.sessions[previous.id];
      if (old) old.load = { kind: "unloaded" };
    });
    const current = live();
    if (shown && current) begin(shown, current.rpc);
  }

  // marking holds the marks in flight, each a session and the position it is
  // marked read through, so a mark goes out once.
  const marking = new Set<string>();

  // markRead marks the shown session read through its unread position once
  // the user sees it: its snapshot is live and the page is visible. The
  // snapshot then shows the turn at that position, since a turn's updates
  // precede its unread event and session/get answers with every update before
  // it.
  function markRead() {
    const session = shown && stored(shown.id);
    const through = session?.unread;
    if (!session || through === undefined || session.load.kind !== "live") return;
    if (document.visibilityState !== "visible") return;
    const mark = `${session.id} ${through}`;
    if (marking.has(mark)) return;
    marking.add(mark);
    connection
      .rpc("session/mark_read", { session_id: session.id, through })
      .catch(() => {})
      .finally(() => marking.delete(mark));
  }

  // begin loads a listed session that has no snapshot yet.
  function begin(view: { id: string }, rpc: Rpc) {
    const session = stored(view.id);
    if (!session) return;
    if (session.load.kind === "unloaded") {
      setStore((s) => {
        const loaded = s.sessions[view.id];
        if (loaded) loaded.load = { kind: "loading" };
      });
    }
    void load(view, rpc);
  }

  // load requests a shown session's snapshot each second, keeping each
  // failure in the session's load, until it is answered, the page shows
  // another session, or the stream ends. It installs the snapshot without
  // replacing the session's view or its open tool details. Live updates start
  // at the session/get response boundary.
  async function load(view: { id: string }, rpc: Rpc) {
    const { id } = view;
    let result: Methods["session/get"][1];
    for (;;) {
      if (view !== shown) return;
      try {
        result = await rpc("session/get", { session_id: id });
        break;
      } catch (e) {
        if (e instanceof Disconnected || (e instanceof RpcError && e.code === notFound)) return;
        if (view !== shown) return;
        const failure = (e as Error).message;
        setStore((s) => {
          const loaded = s.sessions[id];
          if (loaded?.load.kind === "loading") loaded.load.failure = failure;
        });
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    if (view !== shown) return;
    const snapshot = snapshotOf(result);
    setStore((s) => {
      const loaded = s.sessions[id];
      if (!loaded) return;
      const previous = loaded.load.kind === "unloaded" ? undefined : loaded.load.snapshot;
      if (previous) {
        previous.settings = snapshot.settings;
        previous.pending = snapshot.pending;
        previous.context = snapshot.context;
        previous.queued = snapshot.queued;
        previous.usage = snapshot.usage;
        reconcile(snapshot.entries, null)(previous.entries);
        reconcile(snapshot.approvals, "id")(previous.approvals);
      }
      loaded.load = { kind: "live", snapshot: previous ?? snapshot };
    });
    flush();
    controls.get(id)?.reconcilePrompt(snapshot);
    controls.get(id)?.reconcileApprovals(snapshot);
    markRead();
  }

  // A new oxd connection has missed every notification sent while the page
  // was disconnected, so it reloads the lists and the shown session. A reload
  // belongs to the stream that started it: it sends only through that
  // stream's rpc, and ends when that stream does.
  async function reload(rpc: Rpc) {
    setError(undefined);
    const harnessList = await retry(() => rpc("harness/list", {}));
    if (!harnessList) return;
    const workspaceList = await retry(() => rpc("workspace/list", {}));
    if (!workspaceList) return;
    const { harnesses, permission_modes, defaults } = harnessList;
    const { workspaces } = workspaceList;
    const listed = workspaces.flatMap((w) => w.sessions);
    const ids = new Set(listed.map((s) => s.session_id));
    setStore((s) => {
      s.harnesses = harnesses;
      s.permission_modes = permission_modes;
      s.defaults = defaults;
      for (const id of Object.keys(s.sessions)) {
        if (!ids.has(id)) {
          controls.delete(id);
          delete s.sessions[id];
        }
      }
      s.workspaces = workspaces.map((w) => ({
        id: w.workspace_id,
        path: w.path,
        sessions: w.sessions.map((listed) => listed.session_id),
      }));
      for (const w of workspaces) {
        for (const listed of w.sessions) {
          const { session_id: id, label, unread, state } = listed;
          const archived = listed.archived ?? false;
          const pinned = listed.pinned ?? false;
          const session = s.sessions[id];
          if (session) {
            Object.assign(session, { label, unread, archived, pinned, state });
            continue;
          }
          const { harness, directory, worktree, child } = listed;
          s.sessions[id] = {
            id,
            workspaceId: w.workspace_id,
            harness,
            directory,
            worktree,
            child,
            label,
            archived,
            pinned,
            state,
            unread,
            load: { kind: "unloaded" },
          };
        }
      }
    });
    setLive({ rpc });
    setListed(true);
    if (shown && ids.has(shown.id)) begin(shown, rpc);
  }

  // receive applies a frame's notifications to the store in one update, and
  // then tells the sessions' controls what they announced.
  function receive(batch: Notification[]) {
    const after: (() => void)[] = [];
    setStore((s) => {
      for (const notification of batch) applyTo(s, notification, after);
    });
    // The controls and the mark read the store as the batch left it.
    flush();
    for (const effect of after) effect();
  }

  // applyTo applies a notification to the store's draft, and queues on after
  // what it tells the controls and the unread mark.
  function applyTo(s: Store, { method, params }: Notification, after: (() => void)[]) {
    switch (method) {
      case "session/update": {
        const session = s.sessions[params.session_id];
        if (!session) return;
        if (params.type === "state") session.state = params.state;
        else if (params.type === "parked") session.state = "parked";
        if (session.load.kind !== "live") return;
        if (params.type === "prompt" || params.type === "prompt_cancelled") {
          const { message_id } = params;
          const cancelled = params.type === "prompt_cancelled";
          after.push(() => controls.get(params.session_id)?.finishPrompt(message_id, cancelled));
        }
        if (params.type === "approval_answered" || params.type === "approval_cancelled") {
          const { request_id } = params;
          after.push(() => controls.get(params.session_id)?.endApproval(request_id));
        }
        apply(session.load.snapshot, params);
        return;
      }
      case "workspace/created":
        s.workspaces.push({ id: params.workspace_id, path: params.path, sessions: [] });
        return;
      case "workspace/removed":
        s.workspaces = s.workspaces.filter((w) => w.id !== params.workspace_id);
        for (const session of Object.values(s.sessions)) {
          if (session.workspaceId === params.workspace_id) delete s.sessions[session.id];
        }
        return;
      case "session/created": {
        const workspace = s.workspaces.find((w) => w.id === params.workspace_id);
        if (!workspace) return;
        workspace.sessions.push(params.session_id);
        s.sessions[params.session_id] = {
          id: params.session_id,
          workspaceId: params.workspace_id,
          harness: params.harness,
          directory: params.directory,
          worktree: params.worktree,
          child: params.child,
          label: params.label,
          archived: false,
          pinned: false,
          state: params.state,
          unread: params.unread,
          load: { kind: "unloaded" },
        };
        return;
      }
      case "session/configured": {
        const { error } = params;
        if (error !== undefined) after.push(() => controls.get(params.session_id)?.showError(error));
        const load = s.sessions[params.session_id]?.load;
        if (load?.kind !== "live") return;
        load.snapshot.settings = settingsOf(params);
        load.snapshot.pending = params.pending;
        return;
      }
      case "session/unread": {
        const session = s.sessions[params.session_id];
        if (session) session.unread = params.unread;
        after.push(markRead);
        return;
      }
      case "session/read": {
        const session = s.sessions[params.session_id];
        if (session) session.unread = undefined;
        return;
      }
      case "session/labeled": {
        const session = s.sessions[params.session_id];
        if (session) session.label = params.label;
        return;
      }
      case "session/archived":
      case "session/unarchived": {
        const session = s.sessions[params.session_id];
        if (session) session.archived = method === "session/archived";
        return;
      }
      case "session/pinned":
      case "session/unpinned": {
        const session = s.sessions[params.session_id];
        if (session) session.pinned = method === "session/pinned";
        return;
      }
      case "session/destroyed": {
        const session = s.sessions[params.session_id];
        if (!session) return;
        controls.delete(params.session_id);
        const workspace = s.workspaces.find((w) => w.id === session.workspaceId);
        if (workspace) workspace.sessions = workspace.sessions.filter((id) => id !== params.session_id);
        delete s.sessions[params.session_id];
        return;
      }
    }
  }

  // clock is the page's time in milliseconds. It advances once a second while
  // the page is visible, and paces every request the page repeats.
  const [clock, setClock] = createSignal(Date.now());
  onSettled(() => {
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") setClock(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  });

  // A session shown while the page was hidden is read once the page shows.
  onSettled(() => {
    const visible = () => markRead();
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  });

  onSettled(() => {
    connection = connect({
      onConnect: (rpc) => {
        void reload(rpc);
      },
      onNotifications: receive,
      onError: (error) => {
        setLive(undefined);
        setStore((s) => {
          for (const session of Object.values(s.sessions)) {
            if (session.load.kind !== "unloaded") session.load = { kind: "loading", snapshot: session.load.snapshot };
          }
        });
        setError(error);
      },
    });
    return () => connection.close();
  });

  return {
    state: catalog,
    error,
    ready,
    listed,
    clock,
    workspaceOf,
    session,
    workspaces,
    sessionsOf,
    archived,
    pinned,
    busy,
    workspaceBusy,
    listsWorkspace,
    listsSession: (id: string) => stored(id) !== undefined,
    addWorkspace: (path: string) => connection.rpc("workspace/create", { path }),
    // The Settings window's requests: the iPhone pairing code and the
    // OpenRouter API key.
    iphonePairing: () => connection.rpc("iphone/pairing", {}),
    unpairIPhones: () => connection.rpc("iphone/unpair", {}),
    openRouterKey: () => connection.rpc("openrouter/get", {}),
    setOpenRouterKey: (key: string) => connection.rpc("openrouter/set", { key }),
    clearOpenRouterKey: () => connection.rpc("openrouter/clear", {}),
    // removeWorkspace sends a workspace's removal, which shows at once.
    removeWorkspace(id: string) {
      setListing((l) => {
        l.workspaces[id] = "remove";
      });
      return connection.rpc("workspace/remove", { workspace_id: id }).finally(() =>
        setListing((l) => {
          delete l.workspaces[id];
        }),
      );
    },
    // repository is whether a workspace's directory can have worktrees.
    repository: (workspaceId: string) =>
      connection.rpc("workspace/get", { workspace_id: workspaceId }).then((r) => r.repository),
    listFolder: (sessionId: string, path: string) =>
      connection.rpc("session/list_folder", { session_id: sessionId, path }),
    readFile: (sessionId: string, path: string) => connection.rpc("session/read_file", { session_id: sessionId, path }),
    listChanges: (sessionId: string) => connection.rpc("session/list_changes", { session_id: sessionId }),
    show,
    control,
    release,
    destroy: (id: string) => requestFor(id, "destroy"),
    // archive archives a session and those beneath it; discard removes its
    // worktree even when that loses work.
    archive: (id: string, discard = false) =>
      requestFor(id, "archive", () =>
        connection.rpc("session/archive", { session_id: id, ...(discard ? { discard_changes: true } : {}) }),
      ),
    rename: (id: string, title: string) =>
      requestFor(id, "rename", () => connection.rpc("session/rename", { session_id: id, title })),
    unarchive,
    pin: (id: string) => requestFor(id, "pin"),
    unpin: (id: string) => requestFor(id, "unpin"),
  };
}

const OxContext = createContext<ReturnType<typeof createOx>>();

export function OxProvider(props: ParentProps) {
  return <OxContext value={createOx()}>{props.children}</OxContext>;
}

export const useOx = () => useContext(OxContext);
