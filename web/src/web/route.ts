// What the detail pane shows, and the address that keeps it across a reload.
// No DOM here.

import type { Lines } from "./references";
import type { SessionId } from "./session";

/** What can show beside a session's transcript. */
export const panels = ["files", "changes", "processes"] as const;

export type Panel = (typeof panels)[number];

export type Route =
  | { kind: "none" }
  /** A session's transcript, or on a phone one of its panels as a page. */
  | { kind: "session"; id: SessionId; panel?: Panel }
  /** On a phone, the page of a file, by absolute path, at some of its lines. */
  | {
      kind: "session";
      id: SessionId;
      panel: "files";
      file: string;
      lines?: Lines;
    }
  | { kind: "draft"; id: string };

export function routeOf(pathname: string): Route {
  const [, kind, name, page, file, first, last] =
    /^\/(session|draft)\/([^/]+)(?:\/([^/]+)(?:\/([^/]+)(?:\/(\d+)-(\d+))?)?)?$/.exec(
      pathname,
    ) ?? [];
  if (name === undefined) return { kind: "none" };
  const id = decodeURIComponent(name);
  if (kind === "session") {
    const panel = panels.find((panel) => panel === page);
    if (panel === "files" && file !== undefined) {
      const route = {
        kind,
        id,
        panel,
        file: decodeURIComponent(file),
      } as const;
      if (first === undefined) return route;
      return { ...route, lines: { first: Number(first), last: Number(last) } };
    }
    return panel === undefined ? { kind, id } : { kind, id, panel };
  }
  return { kind: "draft", id };
}

/** The address of `route`, equal only for equal routes. */
export function pathOf(route: Route): string {
  if (route.kind === "none") return "/";
  const path = `/${route.kind}/${encodeURIComponent(route.id)}`;
  if (route.kind !== "session" || !route.panel) return path;
  const page = `${path}/${route.panel}`;
  if (!("file" in route)) return page;
  const { file, lines } = route;
  const address = `${page}/${encodeURIComponent(file)}`;
  return lines ? `${address}/${lines.first}-${lines.last}` : address;
}
