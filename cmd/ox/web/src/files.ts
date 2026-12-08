import type { ChangedFile, Changes, FolderEntry, SessionState, Update } from "./protocol";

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

// changesFiles is whether update may follow a change to the session's files:
// a tool's result, or the end of a turn that was running.
export function changesFiles(update: Update, before: SessionState | undefined): boolean {
  if (update.type === "tool_result") return true;
  return update.type === "state" && before === "running" && update.state !== "running";
}
