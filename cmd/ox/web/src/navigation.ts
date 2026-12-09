import { useSyncExternalStore } from "react";
import { none, parent, parseRoute, type Route, routeHash, sessionRoute } from "./route.ts";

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

export function replace(route: Route) {
  if (routeHash(currentRoute()) === routeHash(route)) return;
  history.replaceState(route.kind === "none" ? null : history.state, "", url(route));
  changed();
}
export const select = (id: string | undefined) => replace(id === undefined ? none : sessionRoute(id));

// open goes one level deeper, to route, so a pushed entry's previous entry is
// always its parent.
export function open(route: Route) {
  history.pushState({ pushed: true }, "", url(route));
  changed();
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
