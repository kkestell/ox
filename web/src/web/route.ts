// What the detail pane shows, and the address that keeps it across a reload.
// No DOM here.

import type { SessionId } from "./session";

/** What can show beside a session's transcript. */
export const panels = ["processes", "changes"] as const;

export type Panel = (typeof panels)[number];

export type Route =
  | { kind: "none" }
  /** A session's transcript, or on a phone one of its panels as a page. */
  | { kind: "session"; id: SessionId; panel?: Panel }
  | { kind: "draft"; id: string }
  /** What changed in the checkout at `id`, an absolute path. */
  | { kind: "checkout"; id: string };

export function routeOf(pathname: string): Route {
  const [, kind, name, page] =
    /^\/(session|draft|checkout)\/([^/]+)(?:\/([^/]+))?$/.exec(pathname) ?? [];
  if (name === undefined) return { kind: "none" };
  const id = decodeURIComponent(name);
  if (kind === "session") {
    const panel = panels.find((panel) => panel === page);
    return panel === undefined ? { kind, id } : { kind, id, panel };
  }
  return { kind: kind === "draft" ? "draft" : "checkout", id };
}

/** The address of `route`, equal only for equal routes. */
export function pathOf(route: Route): string {
  if (route.kind === "none") return "/";
  const path = `/${route.kind}/${encodeURIComponent(route.id)}`;
  return route.kind === "session" && route.panel
    ? `${path}/${route.panel}`
    : path;
}
