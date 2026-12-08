// Route is where the page is: the iPhone navigation stack of Ox.app, which the
// Mac layout shows as columns. A session shows its transcript, its file tree
// over it, or a file over the tree; the Mac layout shows the tree in the
// inspector instead, so for it files and transcript look the same.
export type Route =
  | { kind: "none" }
  | { kind: "draft"; workspaceId: string }
  | { kind: "session"; id: string; view: SessionView };

export type SessionView = { kind: "transcript" } | { kind: "files" } | { kind: "file"; path: string };

export const none: Route = { kind: "none" };
export const sessionRoute = (id: string): Route => ({ kind: "session", id, view: { kind: "transcript" } });

// The URL's hash names the route: "#<session>", "#<session>/files",
// "#<session>/files/<path>", or "#new/<workspace>" for a draft. Session IDs
// hold no slash, so the first segment is the session.
export function parseRoute(hash: string): Route {
  try {
    const [head, level, ...rest] = hash.replace(/^#/, "").split("/").map(decodeURIComponent);
    if (!head) return none;
    if (head === "new") return level ? { kind: "draft", workspaceId: level } : none;
    if (level !== "files") return sessionRoute(head);
    const path = rest.join("/");
    return { kind: "session", id: head, view: path ? { kind: "file", path } : { kind: "files" } };
  } catch {
    return none;
  }
}

export function routeHash(route: Route): string {
  switch (route.kind) {
    case "none":
      return "";
    case "draft":
      return `#new/${encodeURIComponent(route.workspaceId)}`;
    case "session": {
      const id = `#${encodeURIComponent(route.id)}`;
      switch (route.view.kind) {
        case "transcript":
          return id;
        case "files":
          return `${id}/files`;
        case "file":
          return `${id}/files/${route.view.path.split("/").map(encodeURIComponent).join("/")}`;
      }
    }
  }
}

// depth is the route's level in the stack: the sidebar, the session or
// draft, its files, and a file.
export function depth(route: Route): number {
  if (route.kind === "none") return 0;
  if (route.kind === "draft") return 1;
  return { transcript: 1, files: 2, file: 3 }[route.view.kind];
}

// parent is the route one level down the stack.
export function parent(route: Route): Route {
  if (route.kind !== "session") return none;
  switch (route.view.kind) {
    case "transcript":
      return none;
    case "files":
      return sessionRoute(route.id);
    case "file":
      return { ...route, view: { kind: "files" } };
  }
}

export const sameRoute = (a: Route, b: Route) => routeHash(a) === routeHash(b);

// trail is the complete stack of levels beneath and including route.
export function trail(route: Route): Route[] {
  const levels = [route];
  while (route.kind !== "none") {
    route = parent(route);
    levels.unshift(route);
  }
  return levels;
}
