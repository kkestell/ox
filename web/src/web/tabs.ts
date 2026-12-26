// The tabs of a session, its chat and the files open beside it, in panes that
// split. No DOM here.

import type { Route } from "./route";
import type { SessionId } from "./session";

/** The absolute path of a file, or `chat`. */
export type Tab = string;

export const chat: Tab = "chat";

export type Pane = {
  readonly id: number;
  /** One at least. */
  readonly tabs: readonly Tab[];
  /** The one of them it shows. */
  readonly shown: Tab;
  /** The one of them, a file's, that the next file opened in it replaces. */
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

/** Every tab is in one pane, and the chat always is. */
export type Tabs = {
  readonly root: Part;
  /** The ID of the pane last used, where files open. */
  readonly active: number;
  /** The ID of the next pane or split. */
  readonly nextId: number;
};

/** A session's before it has a file open. */
export const chatAlone: Tabs = {
  root: { id: 1, tabs: [chat], shown: chat, ephemeral: null },
  active: 1,
  nextId: 2,
};

type Edge = "left" | "right" | "top" | "bottom";

/**
 * Where in a pane a tab drops: split off at an edge, or among its tabs,
 * before one of them or, for null, at the end.
 */
export type Place = Edge | { readonly before: Tab | null };

function panes(part: Part): readonly Pane[] {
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

/** The tabs of `session`, where `tabs` has those of each that had a file open. */
export function tabsOf(
  { tabs }: { tabs: ReadonlyMap<SessionId, Tabs> },
  session: SessionId,
) {
  return tabs.get(session) ?? chatAlone;
}

/** Whether no other tab covers the chat. */
export function chatShown(tabs: Tabs) {
  return paneOf(tabs, chat)?.shown === chat;
}

/**
 * The session whose chat the page shows, if any: no file covers it, nor, with
 * room for one pane, the page of its files or of one of them.
 */
export function chatOnScreen(state: {
  route: Route;
  onePane: boolean;
  tabs: ReadonlyMap<SessionId, Tabs>;
}): SessionId | null {
  const { route, onePane } = state;
  if (route.kind !== "session") return null;
  const covered = onePane
    ? route.panel === "files"
    : !chatShown(tabsOf(state, route.id));
  return covered ? null : route.id;
}

/** Whether a file is open. */
export function anyFile({ root }: Tabs) {
  return !("tabs" in root) || root.tabs.length > 1;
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
function prune(part: Part, id: number): Part {
  if ("tabs" in part) return part;
  const [first, second] = part.parts;
  if (first.id === id) return second;
  if (second.id === id) return first;
  return { ...part, parts: [prune(first, id), prune(second, id)] };
}

/** Which tabs are where, whatever the sizes of their panes. */
function arrangement(part: Part, within?: Axis): string {
  if ("tabs" in part) return JSON.stringify(part.tabs);
  const { axis, parts } = part;
  const inner = parts.map((each) => arrangement(each, axis)).join(axis);
  // Three panes in a row are the same whichever two split first.
  return axis === within ? inner : `(${inner})`;
}

/** `tabs` with `pane` as it is now, showing `tab` and last used. */
function show(tabs: Tabs, pane: Pane, tab: Tab): Tabs {
  const root = replace(tabs.root, pane.id, { ...pane, shown: tab });
  return { ...tabs, root, active: pane.id };
}

/** Shows `tab`, if it is open, and makes its pane the active one. */
export function showTab(tabs: Tabs, tab: Tab): Tabs {
  const pane = paneOf(tabs, tab);
  if (!pane || (pane.shown === tab && pane.id === tabs.active)) return tabs;
  return show(tabs, pane, tab);
}

/**
 * Shows the file at `path`. One not open goes in the active pane, in place of
 * its ephemeral tab or else after the tab it shows, and is ephemeral.
 */
export function openFile(tabs: Tabs, path: string): Tabs {
  if (paneOf(tabs, path)) return showTab(tabs, path);
  const pane = activePane(tabs);
  if (!pane) return tabs;
  const { ephemeral, shown } = pane;
  const list =
    ephemeral === null
      ? pane.tabs.toSpliced(pane.tabs.indexOf(shown) + 1, 0, path)
      : pane.tabs.with(pane.tabs.indexOf(ephemeral), path);
  return show(tabs, { ...pane, tabs: list, ephemeral: path }, path);
}

/** Has the next file opened leave `tab` be. */
export function keepTab(tabs: Tabs, tab: Tab): Tabs {
  const pane = paneOf(tabs, tab);
  if (pane?.ephemeral !== tab) return tabs;
  const kept = { ...pane, ephemeral: null };
  return { ...tabs, root: replace(tabs.root, pane.id, kept) };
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
    const left = { ...pane, tabs: list, shown, ephemeral };
    return { ...tabs, root: replace(tabs.root, pane.id, left) };
  }
  const all = panes(tabs.root);
  const near = all[all.indexOf(pane) - 1] ?? all[1] ?? pane;
  return {
    ...tabs,
    root: prune(tabs.root, pane.id),
    active: tabs.active === pane.id ? near.id : tabs.active,
  };
}

/** Closes a file's tab. Its pane then shows the one that takes its place. */
export function closeTab(tabs: Tabs, tab: Tab): Tabs {
  const pane = paneOf(tabs, tab);
  return pane && tab !== chat ? without(tabs, pane, tab) : tabs;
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
    root: replace(tabs.root, at, split),
    active: added.id,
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
 * The share of `split` its first part has after it grows by `travel` pixels,
 * where the whole has `size`.
 */
export function shareAfter(split: Split, travel: number, size: number) {
  const { axis, share, parts } = split;
  const min = Math.min(share, leastOf(parts[0], axis) / size);
  const max = Math.max(share, 1 - leastOf(parts[1], axis) / size);
  return Math.min(max, Math.max(min, share + travel / size));
}

/** Gives the first part of the split with the ID `id` the share `share`. */
export function resizeSplit(tabs: Tabs, id: number, share: number): Tabs {
  const resize = (part: Part): Part => {
    if ("tabs" in part) return part;
    if (part.id === id) return { ...part, share };
    return { ...part, parts: [resize(part.parts[0]), resize(part.parts[1])] };
  };
  return { ...tabs, root: resize(tabs.root) };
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
  place(root, { left: 0, top: 0, width: 1, height: 1 });
  return {
    panes: placed.sort((a, b) => a.pane.id - b.pane.id),
    splits: splits.sort((a, b) => a.split.id - b.split.id),
  };
}
