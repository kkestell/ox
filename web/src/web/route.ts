// What the detail pane shows, and the address that keeps it across a reload.
// No DOM here.

import type { SessionId } from "./session";

export type Route =
  | { kind: "none" }
  | { kind: "session"; id: SessionId }
  /** Drafts live only in this page, so their address is the root's. */
  | { kind: "draft"; id: string };

export function routeOf(pathname: string): Route {
  const match = /^\/session\/([^/]+)$/.exec(pathname);
  const id = match?.[1];
  if (id === undefined) return { kind: "none" };
  try {
    return { kind: "session", id: decodeURIComponent(id) };
  } catch {
    return { kind: "none" };
  }
}

export function pathOf(route: Route): string {
  return route.kind === "session"
    ? `/session/${encodeURIComponent(route.id)}`
    : "/";
}

/** A string that names `route`, equal for equal routes. */
export function routeKey(route: Route) {
  return route.kind === "none" ? "none" : `${route.kind}:${route.id}`;
}
