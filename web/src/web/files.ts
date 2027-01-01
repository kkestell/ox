// How the page names, orders and marks files. No DOM here.

import type { ChangedFile, FolderEntry } from "../shared/oxd";

/** `path` relative to `directory`, if it is in it. */
export function relative(path: string, directory: string) {
  return path.startsWith(`${directory}/`)
    ? path.slice(directory.length + 1)
    : path;
}

/** The name of the file or folder at `path`. */
export function nameOf(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The folder that holds what is at `path`, an absolute path. */
export function parentOf(path: string) {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

/** What is called `name` in the folder at `path`, an absolute path. */
export function childOf(path: string, name: string) {
  return path === "/" ? `/${name}` : `${path}/${name}`;
}

/** The language of the code at `path`: its extension, or empty without one. */
export function languageOf(path: string) {
  return /\.([^./]+)$/.exec(path)?.[1] ?? "";
}

/** Whether what is at `path` is Markdown, which shows as a preview at first. */
export function isMarkdown(path: string) {
  return /^(md|markdown)$/i.test(languageOf(path));
}

/** Whether what is at `path` is an image that Ox shows, by its name. */
export function isImage(path: string) {
  return /^(png|jpe?g|gif|webp)$/i.test(languageOf(path));
}

const names = new Intl.Collator(undefined, { numeric: true });

/** Folders first, each kind by name, with the numbers in it by value. */
export function inOrder(entries: readonly FolderEntry[]) {
  return entries.toSorted(
    (a, b) =>
      Number(b.folder) - Number(a.folder) || names.compare(a.name, b.name),
  );
}

export type Change = ChangedFile["change"];

/**
 * How each of `files` in the checkout at `top` changed, by absolute path, and
 * each folder that holds one: as all in it did, or `modified` if they differ.
 */
export function changesByPath(
  top: string,
  files: readonly ChangedFile[],
): ReadonlyMap<string, Change> {
  const changes = new Map<string, Change>();
  for (const { path, change } of files) {
    changes.set(childOf(top, path), change);
    for (let end = path.lastIndexOf("/"); end > 0;) {
      const folder = childOf(top, path.slice(0, end));
      const others = changes.get(folder) ?? change;
      changes.set(folder, others === change ? change : "modified");
      end = path.lastIndexOf("/", end - 1);
    }
  }
  return changes;
}
