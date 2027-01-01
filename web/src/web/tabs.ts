// The files open beside a session's chat, in tabs in panes that split. No DOM
// here.

import type { Lines } from "./references";
import { isMarkdown } from "./files";
import type { Route } from "./route";
import type { SessionId } from "./session";

/** The absolute path of the file it shows. */
export type Tab = string;

export type Pane = {
  readonly id: number;
  /** One at least. */
  readonly tabs: readonly Tab[];
  /** The one of them it shows. */
  readonly shown: Tab;
  /** The one of them that the next file opened in it replaces. */
  readonly ephemeral: Tab | null;
};

export type Axis = "x" | "y";

/** Two parts side by side along `x`, or one over the other along `y`. */
export type Split = {
  readonly id: number;
  readonly axis: Axis;
  /** How much of the room the first part has, from 0 to 1. */
  readonly share: number;
  readonly parts: readonly [Part, Part];
};

type Part = Pane | Split;

/** Every tab is in one pane. */
export type Tabs = {
  /** Null with no file open. */
  readonly root: Part | null;
  /** The ID of the pane last used, where files open. */
  readonly active: number;
  /** Whether the user has used the chat since that pane. */
  readonly inChat: boolean;
  /** The ID of the next pane or split. */
  readonly nextId: number;
  /** How much of the room the chat has while a file is open, from 0 to 1. */
  readonly chatShare: number;
  /** The open Markdown files that show their source, not a preview. */
  readonly asSource: ReadonlySet<Tab>;
  /** The lines that the open files show, new for each time one opens at some. */
  readonly lines: ReadonlyMap<Tab, Lines>;
};

/** A session's before it has a file open. */
export const noTabs: Tabs = {
  root: null,
  active: 0,
  inChat: false,
  nextId: 1,
  chatShare: 0.5,
  asSource: new Set(),
  lines: new Map(),
};

type Edge = "left" | "right" | "top" | "bottom";

/**
 * Where in a pane a tab drops: split off at an edge, or among its tabs,
 * before one of them or, for null, at the end.
 */
export type Place = Edge | { readonly before: Tab | null };

function panes(part: Part | null): readonly Pane[] {
  if (part === null) return [];
  return "tabs" in part ? [part] : part.parts.flatMap(panes);
}

function paneOf({ root }: Tabs, tab: Tab) {
  return panes(root).find((pane) => pane.tabs.includes(tab));
}

function activePane({ root, active }: Tabs) {
  return panes(root).find(({ id }) => id === active);
}

/** The tab shown in the pane last used. */
export function activeTab(tabs: Tabs) {
  return activePane(tabs)?.shown;
}

/** The file the user last used, unless they have used the chat since. */
export function fileInUse(tabs: Tabs) {
  return tabs.inChat ? undefined : activeTab(tabs);
}

/** `tabs` once the user has used the chat. */
export function enterChat(tabs: Tabs): Tabs {
  return tabs.inChat ? tabs : { ...tabs, inChat: true };
}

/** The tabs of `session`, where `tabs` has those of each that had a file open. */
export function tabsOf(
  { tabs }: { tabs: ReadonlyMap<SessionId, Tabs> },
  session: SessionId,
) {
  return tabs.get(session) ?? noTabs;
}

/**
 * The session whose chat the page shows, if any: with room for one pane, the
 * page of its files or of one of them covers it.
 */
export function chatOnScreen({
  route,
  onePane,
}: {
  route: Route;
  onePane: boolean;
}): SessionId | null {
  if (route.kind !== "session") return null;
  return onePane && route.panel === "files" ? null : route.id;
}

/** `part` with `next` in place of the one in it with the ID `id`. */
function replace(part: Part, id: number, next: Part): Part {
  if (part.id === id) return next;
  if ("tabs" in part) return part;
  const [first, second] = part.parts;
  return {
    ...part,
    parts: [replace(first, id, next), replace(second, id, next)],
  };
}

/** `part` without the pane in it with the ID `id`, whose room the rest takes. */
function prune(part: Part, id: number): Part | null {
  if (part.id === id) return null;
  if ("tabs" in part) return part;
  const first = prune(part.parts[0], id);
  const second = prune(part.parts[1], id);
  return first && second
    ? { ...part, parts: [first, second] }
    : (first ?? second);
}

/** Which tabs are where, whatever the sizes of their panes. */
function arrangement(part: Part | null, within?: Axis): string {
  if (part === null) return "";
  if ("tabs" in part) return JSON.stringify(part.tabs);
  const { axis, parts } = part;
  const inner = parts.map((each) => arrangement(each, axis)).join(axis);
  // Three panes in a row are the same whichever two split first.
  return axis === within ? inner : `(${inner})`;
}

/** `tabs` with `pane` as it is now. */
function update(tabs: Tabs, pane: Pane): Tabs {
  return { ...tabs, root: tabs.root && replace(tabs.root, pane.id, pane) };
}

/** `tabs` with `pane` as it is now, showing `tab` and last used. */
function show(tabs: Tabs, pane: Pane, tab: Tab): Tabs {
  const shown = update(tabs, { ...pane, shown: tab });
  return { ...shown, active: pane.id, inChat: false };
}

/** `tabs` once `tab` has closed, which opens as a preview again. */
function forget(tabs: Tabs, tab: Tab | null): Tabs {
  return tab === null ? tabs : atLines(asPreview(tabs, tab), tab, null);
}

function asPreview(tabs: Tabs, tab: Tab): Tabs {
  if (!tabs.asSource.has(tab)) return tabs;
  const asSource = new Set(tabs.asSource);
  asSource.delete(tab);
  return { ...tabs, asSource };
}

/** `tabs` with `tab` at `lines`, for which Markdown shows its source. */
function atLines(tabs: Tabs, tab: Tab, lines: Lines | null): Tabs {
  if (!lines && !tabs.lines.has(tab)) return tabs;
  const all = new Map(tabs.lines);
  if (!lines) {
    all.delete(tab);
    return { ...tabs, lines: all };
  }
  const asSource = isMarkdown(tab)
    ? new Set(tabs.asSource).add(tab)
    : tabs.asSource;
  return { ...tabs, asSource, lines: all.set(tab, lines) };
}

/** Shows `tab`, if it is open, and makes its pane the active one. */
export function showTab(tabs: Tabs, tab: Tab): Tabs {
  const pane = paneOf(tabs, tab);
  if (!pane) return tabs;
  const used = pane.id === tabs.active && !tabs.inChat;
  return used && pane.shown === tab ? tabs : show(tabs, pane, tab);
}

/**
 * Shows the file at `path`, at `lines` if there are some. One not open goes in
 * the active pane, in place of its ephemeral tab or else after the tab it
 * shows, and is ephemeral.
 */
export function openFile(
  tabs: Tabs,
  path: string,
  lines: Lines | null = null,
): Tabs {
  return atLines(open(tabs, path), path, lines);
}

function open(tabs: Tabs, path: string): Tabs {
  if (paneOf(tabs, path)) return showTab(tabs, path);
  const pane = activePane(tabs);
  if (!pane) {
    const { nextId: id } = tabs;
    const root = { id, tabs: [path], shown: path, ephemeral: path };
    return { ...tabs, root, active: id, inChat: false, nextId: id + 1 };
  }
  const { ephemeral, shown } = pane;
  const list =
    ephemeral === null
      ? pane.tabs.toSpliced(pane.tabs.indexOf(shown) + 1, 0, path)
      : pane.tabs.with(pane.tabs.indexOf(ephemeral), path);
  const opened = { ...pane, tabs: list, ephemeral: path };
  return show(forget(tabs, ephemeral), opened, path);
}

/** Has the next file opened leave `tab` be. */
export function keepTab(tabs: Tabs, tab: Tab): Tabs {
  const pane = paneOf(tabs, tab);
  if (pane?.ephemeral !== tab) return tabs;
  return update(tabs, { ...pane, ephemeral: null });
}

/**
 * `tabs` without `tab`, which is in `pane`. A pane left empty goes, and if it
 * was the active one, that before it is, or else the first.
 */
function without(tabs: Tabs, pane: Pane, tab: Tab): Tabs {
  const index = pane.tabs.indexOf(tab);
  const list = pane.tabs.toSpliced(index, 1);
  const next = list[index] ?? list.at(-1);
  if (next !== undefined) {
    const shown = pane.shown === tab ? next : pane.shown;
    const ephemeral = pane.ephemeral === tab ? null : pane.ephemeral;
    return update(tabs, { ...pane, tabs: list, shown, ephemeral });
  }
  const all = panes(tabs.root);
  const near = all[all.indexOf(pane) - 1] ?? all[1] ?? pane;
  return {
    ...tabs,
    root: tabs.root && prune(tabs.root, pane.id),
    active: tabs.active === pane.id ? near.id : tabs.active,
  };
}

/** Closes `tab`. Its pane then shows the one that takes its place. */
export function closeTab(tabs: Tabs, tab: Tab): Tabs {
  const pane = paneOf(tabs, tab);
  return pane ? forget(without(tabs, pane, tab), tab) : tabs;
}

/**
 * Shows the source of the open Markdown file `tab`, or its preview again, and
 * makes its pane the active one.
 */
export function toggleSource(tabs: Tabs, tab: Tab): Tabs {
  const shown = showTab(tabs, tab);
  if (tabs.asSource.has(tab)) return asPreview(shown, tab);
  return { ...shown, asSource: new Set(tabs.asSource).add(tab) };
}

/** Shows the source of the file `tab`, if it is open and Markdown. */
export function showSource(tabs: Tabs, tab: Tab): Tabs {
  const previews = isMarkdown(tab) && !tabs.asSource.has(tab);
  return previews && paneOf(tabs, tab) ? toggleSource(tabs, tab) : tabs;
}

/** Whether `tab` is open. */
export function isOpen(tabs: Tabs, tab: Tab) {
  return paneOf(tabs, tab) !== undefined;
}

/**
 * Moves `tab` to `place` in the pane with the ID `to`, which shows it, and
 * keeps it. Returns `tabs` itself if that would leave every tab where it is.
 */
export function moveTab(tabs: Tabs, tab: Tab, to: number, place: Place): Tabs {
  const moved = move(tabs, tab, to, place);
  return arrangement(moved.root) === arrangement(tabs.root) ? tabs : moved;
}

function move(tabs: Tabs, tab: Tab, to: number, place: Place): Tabs {
  const from = paneOf(tabs, tab);
  const target = panes(tabs.root).find(({ id }) => id === to);
  if (!from || !target) return tabs;
  if (typeof place === "string") {
    if (from === target && from.tabs.length === 1) return tabs;
    return splitOff(without(tabs, from, tab), tab, to, place);
  }
  if (place.before === tab) return tabs;
  const others = target.tabs.filter((each) => each !== tab);
  const index =
    place.before === null ? others.length : others.indexOf(place.before);
  const list = others.toSpliced(index, 0, tab);
  const rest = from === target ? tabs : without(tabs, from, tab);
  const ephemeral = target.ephemeral === tab ? null : target.ephemeral;
  return show(rest, { ...target, tabs: list, ephemeral }, tab);
}

/** Opens `tab`, which no pane has, in a pane of its own at an edge of another. */
function splitOff(tabs: Tabs, tab: Tab, at: number, edge: Edge): Tabs {
  const pane = panes(tabs.root).find(({ id }) => id === at);
  if (!pane) return tabs;
  const added: Pane = {
    id: tabs.nextId,
    tabs: [tab],
    shown: tab,
    ephemeral: null,
  };
  const split: Split = {
    id: added.id + 1,
    axis: edge === "left" || edge === "right" ? "x" : "y",
    share: 0.5,
    parts: edge === "left" || edge === "top" ? [added, pane] : [pane, added],
  };
  return {
    ...tabs,
    root: tabs.root && replace(tabs.root, at, split),
    active: added.id,
    inChat: false,
    nextId: added.id + 2,
  };
}

type Box = { left: number; top: number; width: number; height: number };

/** The place in a pane's box that a tab dropped at `x`, `y` goes to. */
export function placeAt(box: Box, x: number, y: number): Place {
  const across = (x - box.left) / box.width;
  const down = (y - box.top) / box.height;
  const nearest = Math.min(across, 1 - across, down, 1 - down);
  if (nearest > 0.25) return { before: null };
  if (nearest === across) return "left";
  if (nearest === 1 - across) return "right";
  return nearest === down ? "top" : "bottom";
}

/** The least size of a pane, in pixels, while there is room for it. */
const least = { x: 200, y: 160 };

/** The least width of the chat, in pixels, while there is room for it. */
const leastChat = 320;

/** The least size of `part` along `axis` that leaves each pane in it its own. */
function leastOf(part: Part, axis: Axis): number {
  if ("tabs" in part) return least[axis];
  const first = leastOf(part.parts[0], axis);
  const second = leastOf(part.parts[1], axis);
  return part.axis === axis
    ? Math.max(first / part.share, second / (1 - part.share))
    : Math.max(first, second);
}

/**
 * What `share` of `size` pixels becomes as its part grows by `travel` of them.
 * Each part keeps its least size, or what it has if that is less.
 */
function grown(
  share: number,
  travel: number,
  size: number,
  [first, second]: readonly [number, number],
) {
  const min = Math.min(share, first / size);
  const max = Math.max(share, 1 - second / size);
  return Math.min(max, Math.max(min, share + travel / size));
}

/**
 * The share of `split` its first part has after it grows by `travel` pixels,
 * where the whole has `size`.
 */
export function shareAfter(split: Split, travel: number, size: number) {
  const { axis, share, parts } = split;
  const [first, second] = parts;
  const both = [leastOf(first, axis), leastOf(second, axis)] as const;
  return grown(share, travel, size, both);
}

/**
 * The CSS width of the chat beside files: its share, but its least width and
 * that of a pane where both fit, and as much of less room as those are to
 * each other.
 */
export function chatWidth({ chatShare }: Tabs) {
  const part = leastChat / (leastChat + least.x);
  return `max(min(${leastChat}px, ${part * 100}%), min(${chatShare * 100}%, 100% - ${least.x}px))`;
}

/**
 * `tabs` with the chat, which was `width` pixels wide, grown by `travel` of the
 * `size` pixels it and the files share.
 */
export function resizeChat(
  tabs: Tabs,
  width: number,
  travel: number,
  size: number,
): Tabs {
  const files = tabs.root ? leastOf(tabs.root, "x") : 0;
  const both = [leastChat, files] as const;
  return { ...tabs, chatShare: grown(width / size, travel, size, both) };
}

/** Gives the first part of the split with the ID `id` the share `share`. */
export function resizeSplit(tabs: Tabs, id: number, share: number): Tabs {
  const resize = (part: Part): Part => {
    if ("tabs" in part) return part;
    if (part.id === id) return { ...part, share };
    return { ...part, parts: [resize(part.parts[0]), resize(part.parts[1])] };
  };
  return { ...tabs, root: tabs.root && resize(tabs.root) };
}

/**
 * Each pane and split with its box, as shares of the whole. They are in the
 * order of their IDs, so one that stays keeps its place among the others.
 */
export function placements({ root }: Tabs) {
  const placed: { pane: Pane; box: Box }[] = [];
  const splits: { split: Split; box: Box }[] = [];
  const place = (part: Part, box: Box) => {
    if ("tabs" in part) {
      placed.push({ pane: part, box });
      return;
    }
    splits.push({ split: part, box });
    const { axis, share, parts } = part;
    const { left, top, width, height } = box;
    if (axis === "x") {
      const first = width * share;
      place(parts[0], { ...box, width: first });
      place(parts[1], { ...box, left: left + first, width: width - first });
    } else {
      const first = height * share;
      place(parts[0], { ...box, height: first });
      place(parts[1], { ...box, top: top + first, height: height - first });
    }
  };
  if (root) place(root, { left: 0, top: 0, width: 1, height: 1 });
  return {
    panes: placed.sort((a, b) => a.pane.id - b.pane.id),
    splits: splits.sort((a, b) => a.split.id - b.split.id),
  };
}
