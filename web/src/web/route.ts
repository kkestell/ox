// What the detail pane shows, and the address that keeps it across a reload.
// No DOM here.

import type { SessionId } from "./session";

export type Route =
  | { kind: "none" }
  /** A session's transcript, or on a phone the page of its shell commands. */
  | { kind: "session"; id: SessionId; processes?: true }
  | { kind: "draft"; id: string };

export function routeOf(pathname: string): Route {
  const [, kind, name, processes] =
    /^\/(session|draft)\/([^/]+)(\/processes)?$/.exec(pathname) ?? [];
  if ((kind !== "session" && kind !== "draft") || name === undefined) {
    return { kind: "none" };
  }
  const id = decodeURIComponent(name);
  return kind === "session" && processes !== undefined
    ? { kind, id, processes: true }
    : { kind, id };
}

/** The address of `route`, equal only for equal routes. */
export function pathOf(route: Route): string {
  if (route.kind === "none") return "/";
  const path = `/${route.kind}/${encodeURIComponent(route.id)}`;
  return route.kind === "session" && route.processes
    ? `${path}/processes`
    : path;
}
