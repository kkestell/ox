import { useSyncExternalStore } from "react";
import type { Layout } from "./layout.ts";
import { none, parent, parseRoute, type Route, routeHash, selectedSession, sessionRoute } from "./route.ts";

// navigation owns the page's history, the one source of the route. Opening
// a deeper level of the phone stack pushes an entry, and back pops it.

const listeners = new Set<() => void>();

// subscribeRoute calls listener when the route may have changed: on the
// browser's history events and on this module's own writes, since pushState
// and replaceState fire none.
export function subscribeRoute(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  window.addEventListener("hashchange", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
    window.removeEventListener("hashchange", listener);
  };
}

export const currentRoute = (): Route => parseRoute(location.hash);

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribeRoute, () => location.hash));
}

// url is route's URL; an empty hash needs the path, since an empty URL leaves
// the current one in place.
const url = (route: Route) => routeHash(route) || location.pathname + location.search;

const changed = () => {
  for (const listener of listeners) listener();
};

// openFiles holds the file each session not shown had open when it was left.
const openFiles = new Map<string, string>();

export function replace(route: Route) {
  const previous = currentRoute();
  if (routeHash(previous) === routeHash(route)) return;
  if (previous.kind === "session" && previous.id !== selectedSession(route)) {
    if (previous.view.kind === "file") openFiles.set(previous.id, previous.view.path);
    else openFiles.delete(previous.id);
  }
  if (route.kind === "session") openFiles.delete(route.id);
  // A desktop replacement can change levels in a stack pushed on the phone.
  // Pop on Back only when the previous history entry is still the parent.
  const sameParent = route.kind !== "none" && routeHash(parent(previous)) === routeHash(parent(route));
  history.replaceState(sameParent ? history.state : null, "", url(route));
  changed();
}
export const select = (id: string | undefined) => replace(id === undefined ? none : sessionRoute(id));

// selectSession chooses a session on the desktop, reopening the file it showed.
export function selectSession(id: string) {
  const path = openFiles.get(id);
  replace(path === undefined ? sessionRoute(id) : { kind: "session", id, view: { kind: "file", path } });
}

// A pushed entry returns to the route it was opened from.
export function open(route: Route) {
  history.pushState({ pushed: true }, "", url(route));
  changed();
}

export function openFileLink(event: MouseEvent, layout: Layout) {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return;
  const anchor = event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[data-ox-file]");
  if (!anchor) return;
  const route = parseRoute(anchor.hash);
  if (route.kind !== "session" || route.view.kind !== "file") return;
  event.preventDefault();
  (layout === "phone" ? open : replace)(route);
}

export const openSession = (id: string) => open(sessionRoute(id));

// back leaves the top level: it pops an entry open pushed, and otherwise, for
// a level reached by a link or a typed URL, replaces the entry with the parent.
export function back() {
  if (history.state?.pushed) {
    history.back();
    return;
  }
  history.replaceState(null, "", url(parent(currentRoute())));
  changed();
}
