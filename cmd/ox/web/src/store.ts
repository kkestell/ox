import { useSyncExternalStore } from "react";
import type { Attention } from "./attention.ts";
import type { Link } from "./connection.ts";
import type { Catalog, ListedSession, Notification, Notifications, Update, Workspace } from "./protocol.ts";
import { type Collapsed, noneCollapsed, type Section, toggleCollapsed, toggleFamily } from "./sidebar.ts";

import { emptyTranscript, project, type Transcript } from "./transcript.ts";

export type Dialog =
  | { readonly kind: "rename"; readonly session_id: string; readonly label: string }
  | { readonly kind: "delete"; readonly session_id: string; readonly label: string }
  // archive asks before archiving a session whose worktree holds work; reason is oxd's.
  | { readonly kind: "archive"; readonly session_id: string; readonly label: string; readonly reason: string }
  | { readonly kind: "add" }
  | { readonly kind: "remove"; readonly workspace_id: string; readonly name: string }
  | { readonly kind: "failed"; readonly title: string; readonly message: string };

// State is everything the client shows. It is replaced on each change, with
// the parts that did not change kept by reference, so a selector that returns
// a part of it changes only when that part does.
export type State = {
  readonly link: Link;
  readonly section: Section;
  readonly collapsed: Collapsed;
  // openFamilies holds the sessions whose families the user opened in the
  // sidebar, in every section.
  readonly openFamilies: ReadonlySet<string>;
  // listing is workspace/list's workspaces, absent until its reply arrives.
  readonly listing?: readonly Workspace[];
  // catalog is harness/list's reply, absent until it arrives.
  readonly catalog?: Catalog;
  // load is the selected session's session/get, absent with none selected.
  readonly load?: SessionLoad;
  readonly dialog?: Dialog;
};

type PendingLoad =
  | { readonly id: string; readonly status: "loading" }
  | { readonly id: string; readonly status: "refreshing"; readonly transcript: Transcript };
export type SessionLoad =
  | PendingLoad
  | { readonly id: string; readonly status: "loaded"; readonly transcript: Transcript }
  | { readonly id: string; readonly status: "failed"; readonly message: string };

export type Store = ReturnType<typeof createStore>;

export function createStore() {
  let state: State = { link: "connecting", section: "workspaces", collapsed: noneCollapsed, openFamilies: new Set() };
  const listeners = new Set<() => void>();
  const set = (next: State) => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // apply applies a batch of notifications in order, notifying subscribers
    // once if any changed the state.
    apply(notifications: readonly Notification[]) {
      let next = notifications.reduce(reduce, state);
      const load = state.load;
      if (load?.status === "loaded") {
        const updates: Update[] = [];
        for (const { method, params } of notifications) {
          if (method !== "session/update") continue;
          const update = params as Notifications["session/update"];
          if (update.session_id === load.id) updates.push(update);
        }
        const transcript = project(load.transcript, updates);
        if (transcript !== load.transcript) next = { ...next, load: { ...load, transcript } };
      }
      set(next);
    },
    setLink(link: Link) {
      if (link !== state.link) set({ ...state, link });
    },
    setListing(listing: readonly Workspace[]) {
      set({ ...state, listing });
    },
    setSection(section: Section) {
      if (state.section !== section) set({ ...state, section });
    },
    toggleCollapsed(section: Section, workspaceId: string) {
      set({ ...state, collapsed: toggleCollapsed(state.collapsed, section, workspaceId) });
    },
    toggleFamily(sessionId: string) {
      set({ ...state, openFamilies: toggleFamily(state.openFamilies, sessionId) });
    },
    setCatalog(catalog: Catalog) {
      set({ ...state, catalog });
    },
    showDialog(dialog: Dialog) {
      set({ ...state, dialog });
    },
    closeDialog() {
      set({ ...state, dialog: undefined });
    },
    loading(id: string) {
      const old = state.load;
      const load: PendingLoad =
        old?.id === id && "transcript" in old
          ? { id, status: "refreshing", transcript: old.transcript }
          : { id, status: "loading" };
      set({ ...state, load });
      return load;
    },
    loaded(request: PendingLoad, history: readonly Update[]) {
      if (state.load !== request) return;
      const transcript = project(
        emptyTranscript,
        history,
        request.status === "refreshing" ? request.transcript.rows : undefined,
      );
      set({ ...state, load: { id: request.id, status: "loaded", transcript } });
    },
    failed(request: PendingLoad, message: string) {
      if (state.load === request) set({ ...state, load: { id: request.id, status: "failed", message } });
    },
    unload() {
      if (state.load) set({ ...state, load: undefined });
    },
  };
}

// Before the listing loads, its reply already reflects these notifications.
function reduce(state: State, notification: Notification): State {
  const { listing } = state;
  if (!listing) return state;
  switch (notification.method) {
    case "workspace/created": {
      const workspace = notification.params as Notifications["workspace/created"];
      return { ...state, listing: [...listing, { ...workspace, sessions: [] }] };
    }
    case "workspace/removed": {
      const { workspace_id } = notification.params as Notifications["workspace/removed"];
      if (!listing.some((w) => w.workspace_id === workspace_id)) return state;
      return { ...state, listing: listing.filter((w) => w.workspace_id !== workspace_id) };
    }
    case "session/created": {
      const { workspace_id, ...session } = notification.params as Notifications["session/created"];
      const i = listing.findIndex((w) => w.workspace_id === workspace_id);
      if (i < 0) return state;
      const workspace = listing[i];
      return { ...state, listing: listing.with(i, { ...workspace, sessions: [...workspace.sessions, session] }) };
    }
    case "session/destroyed": {
      const { session_id } = notification.params as Notifications["session/destroyed"];
      return changeSession(state, session_id, () => undefined);
    }
    case "session/labeled": {
      const { session_id, label } = notification.params as Notifications["session/labeled"];
      return changeSession(state, session_id, (s) => (s.label === label ? s : { ...s, label }));
    }
    case "session/unread": {
      const { session_id, unread } = notification.params as Notifications["session/unread"];
      return changeSession(state, session_id, (s) => (s.unread === unread ? s : { ...s, unread }));
    }
    case "session/read": {
      const { session_id } = notification.params as Notifications["session/read"];
      return changeSession(state, session_id, (s) => {
        if (s.unread === undefined) return s;
        const { unread: _, ...rest } = s;
        return rest;
      });
    }
    case "session/archived":
    case "session/unarchived":
    case "session/pinned":
    case "session/unpinned": {
      const { method } = notification;
      const { session_id } = notification.params as Notifications[typeof method];
      const key = method === "session/archived" || method === "session/unarchived" ? "archived" : "pinned";
      const enabled = method === "session/archived" || method === "session/pinned";
      return changeSession(state, session_id, (s) => {
        if (!!s[key] === enabled) return s;
        if (enabled) return { ...s, [key]: true };
        const { [key]: _, ...rest } = s;
        return rest;
      });
    }
    case "session/update": {
      const update = notification.params as Notifications["session/update"];
      if (update.type !== "state" && update.type !== "parked") return state;
      const next = update.type === "state" ? update.state : "parked";
      return changeSession(state, update.session_id, (s) => (s.state === next ? s : { ...s, state: next }));
    }
    default:
      return state;
  }
}

function changeSession(state: State, id: string, change: (s: ListedSession) => ListedSession | undefined): State {
  const listing = state.listing!;
  for (const [i, workspace] of listing.entries()) {
    const sessions = workspace.sessions;
    const at = sessions.findIndex((s) => s.session_id === id);
    if (at < 0) continue;
    const next = change(sessions[at]);
    if (next === sessions[at]) return state;
    return {
      ...state,
      listing: listing.with(i, { ...workspace, sessions: next ? sessions.with(at, next) : sessions.toSpliced(at, 1) }),
    };
  }
  return state;
}

// listedSession is the listed session id, absent while the listing does not
// hold it.
export function listedSession(state: State, id: string): ListedSession | undefined {
  for (const workspace of state.listing ?? []) {
    const session = workspace.sessions.find((s) => s.session_id === id);
    if (session) return session;
  }
  return undefined;
}

// readThrough is the position to mark the session id read through: its listed
// unread position, while the page is focused and the session's session/get has
// answered, so what the page shows holds that turn.
export function readThrough(state: State, id: string, attention: Attention): number | undefined {
  if (attention !== "focused" || state.load?.id !== id || state.load.status !== "loaded") return undefined;
  return listedSession(state, id)?.unread;
}

export const store = createStore();

// useOx returns select's value of the state, re-rendering when it changes.
// select returns a value held in the state or a primitive, never a new object.
export function useOx<T>(select: (state: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
