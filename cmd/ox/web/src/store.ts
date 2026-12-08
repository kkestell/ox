import { useSyncExternalStore } from "react";
import type { Link } from "./connection.ts";
import type { Catalog, Notification, Notifications, Workspace } from "./protocol.ts";

// State is everything the client shows. It is replaced on each change, with
// the parts that did not change kept by reference, so a selector that returns
// a part of it changes only when that part does.
export type State = {
  readonly link: Link;
  // listing is workspace/list's workspaces, absent until its reply arrives.
  readonly listing?: readonly Workspace[];
  // catalog is harness/list's reply, absent until it arrives.
  readonly catalog?: Catalog;
  // load is the selected session's session/get, absent with none selected.
  readonly load?: SessionLoad;
};

// SessionLoad is session/get for the selected session: in flight, answered,
// or refused by oxd with its message.
export type SessionLoad = { readonly id: string } & (
  | { readonly status: "loading" }
  | { readonly status: "loaded" }
  | { readonly status: "failed"; readonly message: string }
);

export type Store = ReturnType<typeof createStore>;

export function createStore() {
  let state: State = { link: "connecting" };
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
      set(notifications.reduce(reduce, state));
    },
    setLink(link: Link) {
      if (link !== state.link) set({ ...state, link });
    },
    setListing(listing: readonly Workspace[]) {
      set({ ...state, listing });
    },
    setCatalog(catalog: Catalog) {
      set({ ...state, catalog });
    },
    loading(id: string) {
      set({ ...state, load: { id, status: "loading" } });
    },
    // loaded and failed apply only while id is the selected session, so a
    // reply for a session no longer selected is dropped.
    loaded(id: string) {
      if (state.load?.id === id) set({ ...state, load: { id, status: "loaded" } });
    },
    failed(id: string, message: string) {
      if (state.load?.id === id) set({ ...state, load: { id, status: "failed", message } });
    },
    unload() {
      if (state.load) set({ ...state, load: undefined });
    },
  };
}

// reduce applies one notification. Before the listing loads, workspace
// notifications are ignored, since the listing's reply reflects them.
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
    default:
      return state;
  }
}

// sessionLabel is the listed session id's label, absent while the listing
// does not hold it.
export function sessionLabel(state: State, id: string): string | undefined {
  for (const workspace of state.listing ?? []) {
    const session = workspace.sessions.find((s) => s.session_id === id);
    if (session) return session.label;
  }
  return undefined;
}

export const store = createStore();

// useOx returns select's value of the state, re-rendering when it changes.
// select returns a value held in the state or a primitive, never a new object.
export function useOx<T>(select: (state: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
