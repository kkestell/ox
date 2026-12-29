// The page's one model, on the browser's history, storage, notifications, and
// WebSocket.
// Components read it with `useStore` and call its actions on `store`.

import { useMemo, useSyncExternalStore } from "react";
import {
  imagePath,
  type Sharing,
  sharingPath,
  socketPath,
} from "../shared/api";
import { Connection } from "./connection";
import { groups } from "./groups";
import { encode } from "./encode";
import { placeOf, type Repositories } from "./repositories";
import { Model, type State, type Stored } from "./model";
import { openImages } from "./savedImages";
import type { SessionId } from "./session";
import { blank } from "./unsent";
import type { Prompt } from "../shared/oxd";

export type { Dialog, State } from "./model";

/** The value at `key` in local storage, kept across visits. */
const stored = (key: string): Stored => ({
  read: () => localStorage.getItem(key),
  write: (value) => localStorage.setItem(key, value),
});

/** Asks the server where the page is shared, or with `init` to change it. */
async function sharing(init?: RequestInit) {
  const reply = await fetch(sharingPath, init);
  if (!reply.ok) throw new Error(reply.statusText);
  return (await reply.json()) as Sharing;
}

/** As App.module.css asks. */
const onePane = matchMedia("(pointer: coarse) and (orientation: portrait)");

export const store = new Model({
  path: () => location.pathname,
  push: (path) => history.pushState(null, "", path),
  replace: (path) => history.replaceState(null, "", path),
  back: () => history.back(),
  onNavigate(listener) {
    addEventListener("popstate", listener);
    return () => removeEventListener("popstate", listener);
  },
  onePane: () => onePane.matches,
  onPanes(listener) {
    onePane.addEventListener("change", listener);
    return () => onePane.removeEventListener("change", listener);
  },
  focused: () => document.hasFocus(),
  onFocus(listener) {
    addEventListener("focus", listener);
    addEventListener("blur", listener);
    return () => {
      removeEventListener("focus", listener);
      removeEventListener("blur", listener);
    };
  },
  copy(text) {
    if (!navigator.clipboard)
      throw new Error("Clipboard access requires HTTPS or localhost.");
    return navigator.clipboard.writeText(text);
  },
  // Safari on an iPhone has notifications only for pages on the Home Screen.
  askToNotify() {
    if (!("Notification" in window)) return;
    if (Notification.permission === "default") {
      void Notification.requestPermission();
    }
  },
  notify({ tag, title, body }, open) {
    if (!("Notification" in window)) return () => {};
    const notification = new Notification(title, { tag, body });
    notification.onclick = () => {
      window.focus();
      notification.close();
      open();
    };
    return () => notification.close();
  },
  connect: (events) =>
    new Connection(
      events,
      // Relative to the page, in ws: or wss: as the page is in http: or https:.
      () => new WebSocket(socketPath),
    ),
  encode,
  async image(id) {
    const found = await fetch(`${imagePath}/${id}`);
    if (!found.ok) throw new Error(await found.text());
    const file = await found.blob();
    return new File([file], "image", { type: file.type });
  },
  sharing: () => sharing(),
  share: (address) => sharing({ method: "POST", body: address ?? "" }),
  layout: stored("ox.layout"),
  unsent: stored("ox.unsent"),
  images: await openImages(),
});

/**
 * The part of the state `select` picks, re-rendering when it changes. A
 * selector must return the same value for unchanged state: pick parts of it
 * rather than build new objects, which would re-render on every change.
 */
export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.state));
}

/** One empty map, so a selector that finds none returns the same each time. */
const nowhere: Repositories = new Map();

/** The checkout that `path` is in, if any. */
export function usePlace(path: string) {
  const repositories = useStore(
    (state) => state.server?.repositories ?? nowhere,
  );
  return useMemo(() => placeOf(repositories, path), [repositories, path]);
}

/**
 * A number that changes when what is at `path` should be read again: at each
 * of oxd's looks at the repository it is in, if any, and on a new connection.
 * Null while there is no connection to read it over.
 */
export function useScan(path: string) {
  const place = usePlace(path);
  const linked = useStore((state) => state.link === "open");
  return linked ? (place?.repository.scan ?? 0) : null;
}

/** None waiting, so a selector that reads none returns the same each time. */
const none: readonly Prompt[] = [];

/**
 * The messages waiting for `session`'s agent, oldest first. Only the watched
 * session's are known.
 */
export function useWaiting(session: SessionId) {
  return useStore((state) =>
    state.server?.watched?.id === session ? state.server.watched.waiting : none,
  );
}

/**
 * The workspaces and what is in them, rebuilt only when a part of them changes.
 * A draft lists once it has something in it.
 */
export function useGroups() {
  const workspaces = useStore((state) => state.server?.workspaces);
  const sessions = useStore((state) => state.server?.sessions);
  const drafts = useStore((state) => state.drafts);
  return useMemo(
    () =>
      workspaces && sessions
        ? groups(
            workspaces,
            sessions.values(),
            drafts.values().filter((draft) => !blank(draft)),
          )
        : null,
    [workspaces, sessions, drafts],
  );
}
