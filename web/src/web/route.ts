// What the detail pane shows, and the address that keeps it across a reload.
// No DOM here.

import type { SessionId } from "./session";

/** What can show beside a session's transcript. */
export const panels = ["files", "changes", "processes"] as const;

export type Panel = (typeof panels)[number];

export type Route =
  | { kind: "none" }
  /** A session's transcript, or on a phone one of its panels as a page. */
  | { kind: "session"; id: SessionId; panel?: Panel }
  /** On a phone, the page of a file opened from the files, by absolute path. */
  | { kind: "session"; id: SessionId; panel: "files"; file: string }
  | { kind: "draft"; id: string }
  /** The pull requests that concern the user. */
  | { kind: "pulls" };

export function routeOf(pathname: string): Route {
  if (pathname === "/pulls") return { kind: "pulls" };
  const [, kind, name, page, file] =
    /^\/(session|draft)\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(pathname) ??
    [];
  if (name === undefined) return { kind: "none" };
  const id = decodeURIComponent(name);
  if (kind === "session") {
    const panel = panels.find((panel) => panel === page);
    if (panel === "files" && file !== undefined) {
      return { kind, id, panel, file: decodeURIComponent(file) };
    }
    return panel === undefined ? { kind, id } : { kind, id, panel };
  }
  return { kind: "draft", id };
}

/** The address of `route`, equal only for equal routes. */
export function pathOf(route: Route): string {
  if (route.kind === "none") return "/";
  if (route.kind === "pulls") return "/pulls";
  const path = `/${route.kind}/${encodeURIComponent(route.id)}`;
  if (route.kind !== "session" || !route.panel) return path;
  const page = `${path}/${route.panel}`;
  return "file" in route ? `${page}/${encodeURIComponent(route.file)}` : page;
}
