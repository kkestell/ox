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
  let text: string;
  try {
    text = decodeURI(hash.replace(/^#/, ""));
  } catch {
    return none;
  }
  if (!text) return none;
  const [head, level, ...rest] = text.split("/");
  if (head === "new") return level ? { kind: "draft", workspaceId: decodeURIComponent(level) } : none;
  const id = decodeURIComponent(head);
  if (level === undefined) return sessionRoute(id);
  if (level !== "files") return sessionRoute(id);
  const path = rest.join("/");
  return { kind: "session", id, view: path ? { kind: "file", path } : { kind: "files" } };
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
          return `${id}/files/${encodeURI(route.view.path)}`;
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

// selectionOf is what the sidebar shows selected: the route without its
// files levels.
export function selectionOf(route: Route): Route {
  return route.kind === "session" ? sessionRoute(route.id) : route;
}

// pushes is whether going from one route to another adds a history entry:
// it does when the new route is pushed onto the old one's stack, as a
// session onto the sidebar or a file onto its tree, so Back returns to the
// old one. A move sideways, such as to another session, replaces the entry.
export function pushes(from: Route, to: Route): boolean {
  if (depth(to) <= depth(from)) return false;
  let below = to;
  while (depth(below) > depth(from)) below = parent(below);
  return sameRoute(below, from);
}

// macBack is where the Mac layout's Back goes from a file: to the
// transcript, since its tree stays in the inspector.
export function macBack(route: Route): Route {
  return route.kind === "session" ? sessionRoute(route.id) : route;
}
