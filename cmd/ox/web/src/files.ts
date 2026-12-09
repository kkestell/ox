import type { ChangedFile, Changes, FolderEntry, Notification } from "./protocol.ts";

const collator = new Intl.Collator(undefined, { numeric: true });
export function fileOrder(entries: FolderEntry[]) {
  return entries.toSorted(
    (a, b) =>
      Number(b.folder) - Number(a.folder) ||
      collator.compare(a.name, b.name) ||
      (a.name < b.name ? -1 : Number(a.name !== b.name)),
  );
}

export function gitChanges({ branch, files }: Changes) {
  const statuses = new Map<string, ChangedFile["status"]>();
  let added = 0;
  let removed = 0;
  for (const file of files) {
    added += file.added;
    removed += file.removed;
    for (let i = file.path.indexOf("/"); i >= 0; i = file.path.indexOf("/", i + 1)) {
      const path = file.path.slice(0, i);
      const old = statuses.get(path);
      statuses.set(path, old && old !== file.status ? "modified" : file.status);
    }
  }
  for (const { path, status } of files) statuses.set(path, status);
  return { branch, added, removed, statuses };
}

export type Reading<T> =
  | { status: "loading"; data?: T }
  | { status: "ready"; data: T }
  | { status: "failed"; error: string };
export type Git = ReturnType<typeof gitChanges> | null;
export type Files = {
  id: string;
  git: Reading<Git>;
  // Membership means expanded. The root (empty path) is always expanded.
  folders: ReadonlyMap<string, Reading<FolderEntry[]>>;
};
export const joinPath = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

// Removing a folder removes every read below it, including outstanding requests.
export function setFolder(files: Files, path: string, reading?: Reading<FolderEntry[]>): Files {
  const folders = new Map(files.folders);
  if (reading) folders.set(path, reading);
  else folders.delete(path);
  if (reading?.status !== "loading") {
    const children = new Set(
      reading?.status === "ready" ? reading.data.filter((e) => e.folder).map((e) => e.name) : [],
    );
    const prefix = path ? `${path}/` : "";
    for (const expanded of folders.keys()) {
      if (
        expanded !== path &&
        expanded.startsWith(prefix) &&
        !children.has(expanded.slice(prefix.length).split("/", 1)[0])
      )
        folders.delete(expanded);
    }
  }
  return { ...files, folders };
}

export function invalidatesFiles(batch: readonly Notification[], id: string) {
  return batch.some(
    ({ method, params }) =>
      (method === "session/archived" ||
        method === "session/unarchived" ||
        (method === "session/update" && ["tool_result", "result", "exited"].includes(params.type))) &&
      params.session_id === id,
  );
}
