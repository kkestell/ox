import { createStore, reconcile } from "solid-js";
import type { ChangedFile, Changes, FolderEntry, SessionState, Update } from "./protocol";

// Loaded is a reply the file browser shows: its value, or why oxd refused it.
export type Loaded<T> = { kind: "value"; value: T } | { kind: "failed"; message: string };

// Outcome is how a request ended: oxd's reply, or unanswered when the
// connection was lost.
export type Outcome<T> = Loaded<T> | { kind: "lost" };

export type FileStatus = ChangedFile["status"];

// Paths is a record keyed by path. It has no prototype, so any name a folder
// holds is a key of its own.
export type Paths<T> = Record<string, T>;
const paths = <T>(): Paths<T> => Object.create(null);

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const ties = new Intl.Collator(undefined, { numeric: true, sensitivity: "variant", caseFirst: "lower" });

// fileOrder sorts a folder's entries: folders first, then files, each by name
// as Finder compares names.
export function fileOrder(entries: FolderEntry[]): FolderEntry[] {
  return entries.toSorted(
    (a, b) =>
      Number(b.folder) - Number(a.folder) ||
      collator.compare(a.name, b.name) ||
      ties.compare(a.name, b.name) ||
      a.name.length - b.name.length ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

// GitChanges is what the file tree shows of a session's changes: its branch,
// the lines they add and remove, and the status of each changed file and each
// folder above one, by path relative to the session's directory. A folder's
// status is its changed descendants' when they share one, and modified
// otherwise. A path that is both a changed file and above one, as when a file
// replaced a folder, has the file's status.
export type GitChanges = { branch?: string; added: number; removed: number; statuses: Paths<FileStatus> };

export function gitChanges(changes: Changes): GitChanges {
  const folders = paths<FileStatus>();
  const files = paths<FileStatus>();
  let added = 0;
  let removed = 0;
  for (const file of changes.files) {
    added += file.added;
    removed += file.removed;
    files[file.path] = file.status;
    for (let end = file.path.lastIndexOf("/"); end > 0; end = file.path.lastIndexOf("/", end - 1)) {
      const folder = file.path.slice(0, end);
      const old = folders[folder];
      const status = old === undefined || old === file.status ? file.status : "modified";
      // A folder whose status stays has ancestors whose statuses stay too.
      if (old === status) break;
      folders[folder] = status;
    }
  }
  return { branch: changes.branch, added, removed, statuses: Object.assign(folders, files) };
}

// FilesState is what the file tree and the file view show of the selected
// session: the folders the tree has listed, by path, with the root at "";
// the folders it shows open; the file shown, with its text once read; and the
// changes the tree colors its rows by and heads itself with. A folder not yet
// listed is missing, and each listing is in fileOrder.
export type FilesState = {
  folders: Paths<Loaded<FolderEntry[]>>;
  expanded: Paths<true>;
  file?: { path: string; text?: Loaded<string> };
  changes?: Loaded<GitChanges>;
};

export const emptyFiles = (): FilesState => ({ folders: paths(), expanded: paths() });

// Link sends the file browser's requests to oxd. connected is whether a
// request can be sent now; one asked for while it cannot is sent once the
// browser is told the link is up.
export type Link = {
  connected(): boolean;
  listFolder(session: string, path: string): Promise<Outcome<FolderEntry[]>>;
  readFile(session: string, path: string): Promise<Outcome<string>>;
  listChanges(session: string): Promise<Outcome<Changes>>;
};

// Target is what a request lists or reads, as a key: "folder:<path>",
// "file:<path>", or "changes".
type Target = `folder:${string}` | `file:${string}` | "changes";

// changesFiles is whether update may follow a change to the session's files:
// a tool's result, or the end of a turn that was running.
export function changesFiles(update: Update, before: SessionState | undefined): boolean {
  if (update.type === "tool_result") return true;
  return update.type === "state" && before === "running" && update.state !== "running";
}

// createFileBrowser keeps the contents of the selected session's file tree
// and file view, and asks oxd for what they show.
// Listings are asked for only while the tree is on screen, and the shown
// file's text whether or not it is. A refresh asked for while the same
// request is in flight sends it once more when it settles, so a burst sends at
// most two. One changes listing runs at a time, whichever session it lists. A
// request the lost connection cut off is sent again on the next connection,
// unless what it was for is gone. Reconcile applies each reply to the
// existing store so unchanged fields redraw nothing.
export function createFileBrowser(link: Link) {
  const [state, setState] = createStore<FilesState>(emptyFiles());
  // The selection identifies the requests for one visit to a session. The
  // route supplies its visible tree and requested file.
  let selection: { id: string; shown: boolean; path?: string } | undefined;
  // asking holds the listings and reads in flight for the selected session,
  // each by a token its reply must still match.
  const asking = new Map<Target, object>();
  // listingChanges is the changes listing in flight, kept across a selection
  // change.
  let listingChanges: object | undefined;
  // refetch holds the requests asked for again while in flight, and unsent
  // those asked for while the link was down.
  const refetch = new Set<Target>();
  const unsent = new Set<Target>();
  const isRead = (target: Target) => target.startsWith("file:");

  function fetch(target: Target) {
    if (selection === undefined || !(selection.shown || isRead(target))) return;
    const inFlight = target === "changes" ? listingChanges !== undefined : asking.has(target);
    if (inFlight) {
      refetch.add(target);
      return;
    }
    if (!link.connected()) {
      unsent.add(target);
      return;
    }
    unsent.delete(target);
    const token = {};
    const from = selection;
    if (target === "changes") {
      listingChanges = token;
      void link.listChanges(from.id).then((outcome) => settle(target, token, from, outcome));
      return;
    }
    asking.set(target, token);
    const path = target.slice(target.indexOf(":") + 1);
    const request: Promise<Outcome<unknown>> = isRead(target)
      ? link.readFile(from.id, path)
      : link.listFolder(from.id, path);
    void request.then((outcome) => settle(target, token, from, outcome));
  }

  // settle shows a reply unless it is for a session no longer selected or
  // what it was for is gone, and sends what was asked for meanwhile.
  function settle(target: Target, token: object, from: { id: string }, outcome: Outcome<unknown>) {
    if (target === "changes") {
      if (listingChanges !== token) return;
      listingChanges = undefined;
    } else {
      if (asking.get(target) !== token) return;
      asking.delete(target);
    }
    const current = from === selection;
    const wanted = refetch.delete(target);
    if (outcome.kind === "lost") {
      if (current || wanted) fetch(target);
      return;
    }
    if (wanted) fetch(target);
    if (!current) return;
    setState((s) => {
      if (target === "changes") {
        const loaded = outcome.kind === "value" ? value(gitChanges(outcome.value as Changes)) : outcome;
        if (s.changes) reconcile(loaded, null)(s.changes);
        else s.changes = loaded;
      } else if (target.startsWith("folder:")) {
        const path = target.slice("folder:".length);
        const loaded = outcome.kind === "value" ? value(fileOrder(outcome.value as FolderEntry[])) : outcome;
        if (s.folders[path]) reconcile(loaded, "name")(s.folders[path]);
        else s.folders[path] = loaded;
      } else if (s.file) {
        const loaded = outcome as Loaded<string>;
        if (s.file.text) reconcile(loaded, null)(s.file.text);
        else s.file.text = loaded;
      }
    });
  }

  // refresh lists the directory, each expanded folder, and the changes again,
  // keeping what the tree shows until the new listings arrive.
  function refresh(expanded = Object.keys(state.expanded)) {
    fetch("folder:");
    for (const path of expanded) fetch(`folder:${path}`);
    fetch("changes");
  }

  function forgetReads() {
    for (const set of [asking, refetch, unsent]) {
      for (const target of set.keys()) if (isRead(target)) set.delete(target);
    }
  }

  return {
    state: state as Readonly<FilesState>,
    // show takes the window's route as one operation. A new selection has
    // no expanded folders or loaded file, even before the draft commits.
    show(id: string | undefined, shown: boolean, path?: string) {
      if (id !== selection?.id) {
        selection = id === undefined ? undefined : { id, shown, path };
        setState((s) => {
          s.folders = paths();
          s.expanded = paths();
          s.file = path === undefined ? undefined : { path };
          s.changes = undefined;
        });
        asking.clear();
        refetch.clear();
        unsent.clear();
        refresh([]);
        if (path !== undefined) fetch(`file:${path}`);
        return;
      }
      if (!selection) return;
      if (shown !== selection.shown) {
        selection.shown = shown;
        if (shown) refresh();
        else
          for (const set of [refetch, unsent]) {
            for (const target of set) if (!isRead(target)) set.delete(target);
          }
      }
      if (path !== selection.path) {
        selection.path = path;
        forgetReads();
        setState((s) => {
          s.file = path === undefined ? undefined : { path };
        });
        if (path !== undefined) fetch(`file:${path}`);
      }
    },
    // setExpanded opens or closes a folder. An opened folder is listed again.
    setExpanded(path: string, open: boolean) {
      setState((s) => {
        if (open) s.expanded[path] = true;
        else delete s.expanded[path];
      });
      if (open) fetch(`folder:${path}`);
    },
    // reread reads the shown file again without clearing its text.
    reread() {
      if (selection?.path !== undefined) fetch(`file:${selection.path}`);
    },
    // updated refreshes the tree after an update to the selected session that
    // may follow a change to its files. before is the session's state before
    // update.
    updated(id: string, update: Update, before: SessionState | undefined) {
      if (id === selection?.id && changesFiles(update, before)) refresh();
    },
    // connected sends the requests asked for while the link was down.
    connected() {
      for (const target of [...unsent]) fetch(target);
    },
  };
}

export type FileBrowser = ReturnType<typeof createFileBrowser>;

const value = <T>(v: T): Loaded<T> => ({ kind: "value", value: v });
