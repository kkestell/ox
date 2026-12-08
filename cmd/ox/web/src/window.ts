// The window's decisions, ported from Ox.app's ContentView, DetailView, and
// Store: titles, which workspace a new session starts in, and what each
// dialog says and allows.

import type { Route } from "./routes";

// Confirmation is the question waiting on the user before a destructive
// action, named by its target's label.
export type Confirmation =
  | { kind: "destroy"; id: string; label: string }
  | { kind: "removeWorkspace"; id: string; name: string }
  // archive asks to archive the session anyway, discarding the work in its
  // worktree that oxd gave as the reason it refused.
  | { kind: "archive"; id: string; label: string; reason: string };

// confirmationText is what a confirmation says, and its button.
export function confirmationText(question: Confirmation) {
  switch (question.kind) {
    case "destroy":
      return {
        title: `Delete “${question.label}”?`,
        message: "You can’t undo this action.",
        button: "Delete",
        destructive: true,
      };
    case "removeWorkspace":
      return {
        title: `Remove “${question.name}”?`,
        message: "The folder stays on disk.",
        button: "Remove",
        destructive: false,
      };
    case "archive":
      return {
        title: `Archive “${question.label}” anyway?`,
        message: `The ${question.reason}. Archiving deletes the worktree and this work. You can’t undo this action.`,
        button: "Archive",
        destructive: true,
      };
  }
}

// canAddWorkspace is whether the Add Workspace field holds an absolute path.
export const canAddWorkspace = (path: string) => path.startsWith("/");

// canRename is whether the Rename field holds more than whitespace.
export const canRename = (title: string) => title.trim() !== "";

// fileName and folderOf split a file's path into the title and subtitle the
// Mac layout shows while the file does.
export const fileName = (path: string) => path.split("/").at(-1) ?? path;
export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

// title is the window's title for a route: the file shown, "New Session"
// for a draft, the session's label, or "Ox" with nothing selected.
export function title(route: Route, label: string | undefined): string {
  switch (route.kind) {
    case "none":
      return "Ox";
    case "draft":
      return "New Session";
    case "session":
      return route.view.kind === "file" ? fileName(route.view.path) : (label ?? "Ox");
  }
}

// newSessionWorkspace is the workspace a new session starts in: the one
// asked for, else the selected draft's or session's, else the first shown.
// It is undefined when no workspace shows.
export function newSessionWorkspace(
  shown: readonly string[],
  asked: string | undefined,
  selected: string | undefined,
): string | undefined {
  const wanted = asked ?? selected;
  return shown.find((id) => id === wanted) ?? shown[0];
}

// pairingAddress is the address an iPhone pairing code sends the iPhone to:
// the host and port of its ox:// URL.
export function pairingAddress(code: string): string | undefined {
  let url: URL;
  try {
    url = new URL(code);
  } catch {
    return undefined;
  }
  if (url.protocol !== "ox:" || !url.hostname || !url.port) return undefined;
  return `${url.hostname.replace(/^\[(.*)\]$/, "$1")}:${url.port}`;
}
