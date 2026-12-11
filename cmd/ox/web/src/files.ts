import type { ChangedFile, Changes, FileContent, FolderEntry, ListedSession, Notification } from "./protocol.ts";
import { fileName, type PreviewView, type Route, routeHash } from "./route.ts";

export const canBrowseFiles = (session?: ListedSession) => !!session && !session.archived;

// Relative links start at the author's base; only files below the viewer's directory can open.
export type FileLinks = { readonly session: string; readonly directory: string; readonly base?: string };
export function sessionFileLinks(session?: ListedSession): FileLinks | undefined {
  return session && canBrowseFiles(session)
    ? { session: session.session_id, directory: session.directory, base: session.directory }
    : undefined;
}

type LinkTarget =
  | { kind: "external" }
  | { kind: "fragment"; id: string }
  | { kind: "file"; path: string }
  | { kind: "unavailable" };
export function linkTarget(href: string, links?: FileLinks): LinkTarget {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return { kind: "external" };
  let path: string;
  try {
    if (href.startsWith("#")) return { kind: "fragment", id: decodeURIComponent(href.slice(1)) };
    path = decodeURIComponent(href.split(/[?#]/, 1)[0]).replace(/:\d+(?::\d+)?$/, "");
  } catch {
    return { kind: "unavailable" };
  }
  if (!links || !path || (!path.startsWith("/") && !links.base)) return { kind: "unavailable" };
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${links.base}/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const absolute = `/${parts.join("/")}`;
  const prefix = `${links.directory.replace(/\/+$/, "")}/`;
  return absolute.startsWith(prefix) && absolute.length > prefix.length
    ? { kind: "file", path: absolute.slice(prefix.length) }
    : { kind: "unavailable" };
}

export function linkAttributes(href: string, links?: FileLinks): Record<string, string> | undefined {
  const target = linkTarget(href, links);
  switch (target.kind) {
    case "unavailable":
      return undefined;
    case "external":
      return { href };
    case "fragment":
      return { href, "data-ox-fragment": target.id };
    case "file":
      return { href: routeHash({ kind: "session", id: links!.session, view: target }), "data-ox-file": "" };
  }
}

export type PreviewTarget = { id: string; view: PreviewView; key: string };
export function previewTarget(route: Route): PreviewTarget | undefined {
  if (route.kind === "session" && (route.view.kind === "file" || route.view.kind === "image"))
    return { id: route.id, view: route.view, key: routeHash(route) };
  return undefined;
}
export type Preview = { key: string; reading: Reading<FileContent> };

// A Markdown file previews rendered until the user shows its source.
export const markdownFile = (view: PreviewView) => view.kind === "file" && /\.(?:md|markdown)$/i.test(view.path);

// A rendered file's relative links start at its own folder.
export function renderedFileLinks(session: ListedSession | undefined, path: string): FileLinks | undefined {
  const links = sessionFileLinks(session);
  const folder = path.split("/").slice(0, -1).join("/");
  return links && folder ? { ...links, base: `${links.directory.replace(/\/+$/, "")}/${folder}` } : links;
}
export type PreviewHeading = { title: string; subtitle?: string };
export function previewHeading(target: PreviewTarget, directory?: string): PreviewHeading {
  if (target.view.kind === "image") return { title: "Image" };
  const path = target.view.path;
  const folder = path.split("/").slice(0, -1).join("/");
  return {
    title: fileName(path),
    subtitle: directory && folder ? `${directory.replace(/\/$/, "")}/${folder}` : directory,
  };
}

const languages: Readonly<Record<string, string>> = {
  swift: "swift",
  go: "go",
  py: "python",
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  json: "json",
  bash: "bash",
  sh: "bash",
  rs: "rust",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  html: "xml",
  xml: "xml",
  svg: "xml",
  css: "css",
  rb: "ruby",
  java: "java",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  md: "markdown",
  markdown: "markdown",
};
export function fileLanguage(path: string): string | undefined {
  const name = fileName(path);
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return name.includes(".") && Object.hasOwn(languages, extension) ? languages[extension] : undefined;
}

const collator = new Intl.Collator(undefined, { numeric: true });
export function fileOrder(entries: FolderEntry[]) {
  return entries.toSorted(
    (a, b) =>
      Number(b.folder) - Number(a.folder) ||
      collator.compare(a.name, b.name) ||
      (a.name < b.name ? -1 : Number(a.name !== b.name)),
  );
}

const graphemes = new Intl.Segmenter();
export function branchHalves(name: string) {
  const letters = Array.from(graphemes.segment(name), (part) => part.segment);
  const middle = Math.ceil(letters.length / 2);
  return [letters.slice(0, middle).join(""), letters.slice(middle).join("")] as const;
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
      method === "session/update" &&
      ["tool_result", "result", "exited"].includes(params.type) &&
      params.session_id === id,
  );
}
