// Route is where the page is: the phone's stack, which the desktop shows as
// columns. A session shows its detail, its files over it, or a file over them.
export type Route =
  | { kind: "none" }
  | { kind: "draft"; id: string }
  | { kind: "session"; id: string; view: SessionView };

export type SessionView = { kind: "detail" } | { kind: "files" } | { kind: "file"; path: string };

export const none: Route = { kind: "none" };

export const sessionRoute = (id: string): Route => ({ kind: "session", id, view: { kind: "detail" } });

// The hash names the route: "", "#<session>", "#<session>/files", or
// "#<session>/files/<path>", each segment URI-encoded. Session IDs hold no
// slash, so the first segment is the session.
export function parseRoute(hash: string): Route {
  let segments: string[];
  try {
    segments = hash.replace(/^#/, "").split("/").map(decodeURIComponent);
  } catch {
    return none;
  }
  const [id, level, ...rest] = segments;
  if (!id) return none;
  if (id === "new" && level !== undefined) return level && !rest.length ? { kind: "draft", id: level } : none;
  if (level !== "files") return sessionRoute(id);
  const path = rest.join("/");
  return { kind: "session", id, view: path ? { kind: "file", path } : { kind: "files" } };
}

export function routeHash(route: Route): string {
  if (route.kind === "none") return "";
  if (route.kind === "draft") return `#new/${encodeURIComponent(route.id)}`;
  const id = `#${encodeURIComponent(route.id)}`;
  switch (route.view.kind) {
    case "detail":
      return id;
    case "files":
      return `${id}/files`;
    case "file":
      return `${id}/files/${route.view.path.split("/").map(encodeURIComponent).join("/")}`;
  }
}

// depth is the route's level in the stack: the sidebar, the session, its
// files, and a file.
export function depth(route: Route): 0 | 1 | 2 | 3 {
  if (route.kind === "none") return 0;
  if (route.kind === "draft") return 1;
  return ({ detail: 1, files: 2, file: 3 } as const)[route.view.kind];
}

// parent is the route one level down the stack.
export function parent(route: Route): Route {
  if (route.kind !== "session") return none;
  switch (route.view.kind) {
    case "detail":
      return none;
    case "files":
      return sessionRoute(route.id);
    case "file":
      return { ...route, view: { kind: "files" } };
  }
}

export const selectedSession = (route: Route): string | undefined => (route.kind === "session" ? route.id : undefined);

export const fileName = (path: string) => path.split("/").at(-1) ?? path;
