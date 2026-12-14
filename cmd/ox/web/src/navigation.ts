import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { Layout } from "./layout.ts";
import { none, parent, parseRoute, type Route, routeHash, sessionRoute } from "./route.ts";
import { store, tabsOf } from "./store.ts";
import { type Edge, focusedTab, type TabId, tabView } from "./tabs.ts";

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
  const previous = currentRoute();
  if (routeHash(previous) === routeHash(route)) return;
  // A desktop replacement can change levels in a stack pushed on the phone.
  // Pop on Back only when the previous history entry is still the parent.
  const sameParent = route.kind !== "none" && routeHash(parent(previous)) === routeHash(parent(route));
  history.replaceState(sameParent ? history.state : null, "", url(route));
  changed();
}
export const select = (id: string | undefined) => replace(id === undefined ? none : sessionRoute(id));

export const tabRoute = (id: string, tab: TabId): Route => ({ kind: "session", id, view: tabView(tab) });
export const focusTab = (id: string, tab: TabId) => replace(tabRoute(id, tab));
export const selectSession = (id: string) => focusTab(id, focusedTab(tabsOf(store.get(), id)));

export function closeTab(id: string, tab: TabId) {
  store.closeTab(id, tab);
  selectSession(id);
}

export function moveTab(id: string, tab: TabId, pane: number, edge: Edge, before?: TabId) {
  store.moveTab(id, tab, pane, edge, before);
  selectSession(id);
}

// Safari before 18.2 has no view transition types; it changes screens without
// sliding.
const slides = typeof ViewTransition !== "undefined" && "types" in ViewTransition.prototype;

// sliding is set from a slide's start until its update runs, while the old
// screen still shows; a tap in that time would act on a screen already left.
let sliding = false;

// slide moves through the phone stack in a view transition of the given type,
// which base.css animates as a push or a pop. update changes the route and
// renders it. Safari's back swipe pops without one, so its own animation plays
// alone.
function slide(type: "push" | "pop", update: () => void | Promise<void>) {
  if (!slides) {
    void update();
    return;
  }
  if (sliding) return;
  sliding = true;
  document.startViewTransition({
    update: () => {
      sliding = false;
      return update();
    },
    types: [type],
  });
}

// A pushed entry returns to the route it was opened from.
export function open(route: Route) {
  slide("push", () => {
    history.pushState({ pushed: true }, "", url(route));
    flushSync(changed);
  });
}

// A file link opens its preview; a fragment scrolls only its own document, without navigating.
export function followLink(event: MouseEvent, layout: Layout) {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return;
  const anchor =
    event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[data-ox-file], a[data-ox-fragment]");
  if (!anchor) return;
  const id = anchor.dataset.oxFragment;
  if (id !== undefined) {
    event.preventDefault();
    anchor
      .closest("[data-ox-document]")
      ?.querySelector(`[data-ox-heading="${CSS.escape(id)}"]`)
      ?.scrollIntoView();
    return;
  }
  const route = parseRoute(anchor.hash);
  if (route.kind !== "session" || route.view.kind !== "file") return;
  event.preventDefault();
  (layout === "phone" ? open : replace)(route);
}

export const openSession = (id: string) => open(sessionRoute(id));

// back leaves the top level: it pops an entry open pushed, and otherwise, for
// a level reached by a link or a typed URL, replaces the entry with the parent.
export function back() {
  slide("pop", () => (history.state?.pushed ? pop() : replaceWithParent()));
}

const pop = () =>
  new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(flushSync(changed)), { once: true });
    history.back();
  });

function replaceWithParent() {
  history.replaceState(null, "", url(parent(currentRoute())));
  flushSync(changed);
}
