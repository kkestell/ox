// What the detail pane shows, and the address that keeps it across a reload.
// No DOM here.

import type { SessionId } from "./session";

export type Route =
  | { kind: "none" }
  | { kind: "session"; id: SessionId }
  | { kind: "draft"; id: string };

export function routeOf(pathname: string): Route {
  const [, kind, id] = /^\/(session|draft)\/([^/]+)$/.exec(pathname) ?? [];
  if ((kind !== "session" && kind !== "draft") || id === undefined) {
    return { kind: "none" };
  }
  return { kind, id: decodeURIComponent(id) };
}

export function pathOf(route: Route): string {
  return route.kind === "none"
    ? "/"
    : `/${route.kind}/${encodeURIComponent(route.id)}`;
}

/** A string that names `route`, equal for equal routes. */
export function routeKey(route: Route) {
  return route.kind === "none" ? "none" : `${route.kind}:${route.id}`;
}
