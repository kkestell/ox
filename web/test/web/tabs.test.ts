import { expect, test } from "bun:test";
import {
  activeTab,
  anyFile,
  chat,
  chatAlone,
  chatShown,
  closeTab,
  keepTab,
  moveTab,
  openFile,
  placeAt,
  placements,
  resizeSplit,
  shareAfter,
  showTab,
  type Tab,
  type Tabs,
} from "../../src/web/tabs";

const [a, b, c] = ["/a", "/b", "/c"];

/** The tabs after opening each of `files` to stay. */
function having(...files: Tab[]) {
  return files.reduce(
    (tabs, file) => keepTab(openFile(tabs, file), file),
    chatAlone,
  );
}

/** Each pane's tabs in the order they opened, with the one shown in brackets. */
function shape(tabs: Tabs) {
  return placements(tabs).panes.map(({ pane }) =>
    pane.tabs.map((tab) => (tab === pane.shown ? `[${tab}]` : tab)).join(" "),
  );
}

/** The tab of each pane that the next file opened in it replaces. */
function ephemerals(tabs: Tabs) {
  return placements(tabs).panes.map(({ pane }) => pane.ephemeral);
}

function boxes(tabs: Tabs) {
  return placements(tabs).panes.map(({ box }) => Object.values(box));
}

/** The chat beside `a` over `b`, whose panes are 1, 2 and 4. */
const three = moveTab(moveTab(having(a, b), a, 1, "right"), b, 2, "bottom");

test("a file opens after the tab shown, and the next one takes its place", () => {
  expect(anyFile(chatAlone)).toBe(false);
  const one = openFile(chatAlone, a);
  expect(shape(one)).toEqual(["chat [/a]"]);
  expect(chatShown(one)).toBe(false);
  expect(ephemerals(one)).toEqual([a]);
  const kept = openFile(showTab(having(a, b), a), c);
  expect(shape(kept)).toEqual(["chat /a [/c] /b"]);
});

test("a file opens in the pane last used, and leaves the others be", () => {
  const both = openFile(showTab(openFile(three, c), chat), "/d");
  expect(shape(both)).toEqual(["chat [/d]", "[/a]", "/b [/c]"]);
  expect(activeTab(both)).toBe("/d");
  expect(ephemerals(both)).toEqual(["/d", null, c]);
  const next = openFile(showTab(both, b), "/e");
  expect(shape(next)).toEqual(["chat [/d]", "[/a]", "/b [/e]"]);
  expect(ephemerals(keepTab(next, "/d"))).toEqual([null, null, "/e"]);
  expect(ephemerals(closeTab(next, "/e"))).toEqual(["/d", null, null]);
});

test("a file already open is shown where it is, and replaces nothing", () => {
  const tabs = openFile(having(a), b);
  const shown = openFile(tabs, a);
  expect(shape(shown)).toEqual(["chat [/a] /b"]);
  expect(ephemerals(shown)).toEqual([b]);
  expect(showTab(shown, a)).toBe(shown);
  expect(activeTab(openFile(showTab(three, chat), b))).toBe(b);
});

test("a file kept stays as the next one opens", () => {
  const kept = keepTab(openFile(chatAlone, a), a);
  expect(shape(openFile(kept, b))).toEqual(["chat /a [/b]"]);
  expect(keepTab(kept, b)).toBe(kept);
});

test("closing a tab shows the next, or else the one before, and never closes the chat", () => {
  const tabs = having(a, b, c);
  expect(shape(closeTab(showTab(tabs, b), b))).toEqual(["chat /a [/c]"]);
  expect(shape(closeTab(tabs, c))).toEqual(["chat /a [/b]"]);
  expect(shape(closeTab(tabs, a))).toEqual(["chat /b [/c]"]);
  expect(closeTab(tabs, chat)).toBe(tabs);
  const last = closeTab(openFile(chatAlone, a), a);
  expect(last).toEqual(chatAlone);
});

test("a pane left empty gives its room to the rest, and its use to the one before", () => {
  const closed = closeTab(three, b);
  expect(boxes(closed)).toEqual([
    [0, 0, 0.5, 1],
    [0.5, 0, 0.5, 1],
  ]);
  expect(activeTab(closed)).toBe(a);
  expect(boxes(closeTab(closed, a))).toEqual([[0, 0, 1, 1]]);
  expect(activeTab(closeTab(showTab(three, a), a))).toBe(chat);
  const first = moveTab(openFile(chatAlone, a), a, 1, "left");
  expect(activeTab(closeTab(first, a))).toBe(chat);
});

test("a tab moves among the tabs of any pane, and stays there", () => {
  const tabs = openFile(having(a, b), c);
  const first = moveTab(tabs, c, 1, { before: chat });
  expect(shape(first)).toEqual(["[/c] chat /a /b"]);
  expect(ephemerals(first)).toEqual([null]);
  expect(shape(moveTab(tabs, chat, 1, { before: null }))).toEqual([
    "/a /b /c [chat]",
  ]);
  expect(shape(moveTab(three, chat, 2, { before: a }))).toEqual([
    "[chat] /a",
    "[/b]",
  ]);
});

test("a move that would change nothing does nothing", () => {
  const tabs = openFile(having(a), b);
  expect(moveTab(tabs, a, 1, { before: a })).toBe(tabs);
  expect(moveTab(tabs, a, 1, { before: b })).toBe(tabs);
  expect(moveTab(tabs, b, 1, { before: null })).toBe(tabs);
  expect(moveTab(three, a, 2, "left")).toBe(three);
  // Beside the pane it is beside already, however the row was split.
  expect(moveTab(three, b, 2, "bottom")).toBe(three);
  const row = moveTab(three, b, 2, "right");
  const other = moveTab(moveTab(having(a, b), b, 1, "right"), a, 1, "right");
  expect(moveTab(row, b, 2, "right")).toBe(row);
  expect(moveTab(other, a, 1, "right")).toBe(other);
  expect(moveTab(row, a, 1, "right")).toBe(row);
});

test("a tab dropped at an edge splits off there, and splits nest", () => {
  const half = { left: 0, top: 0, width: 1, height: 1 };
  const taken = {
    left: { ...half, width: 0.5 },
    right: { ...half, left: 0.5, width: 0.5 },
    top: { ...half, height: 0.5 },
    bottom: { ...half, top: 0.5, height: 0.5 },
  };
  for (const edge of ["left", "right", "top", "bottom"] as const) {
    const split = moveTab(openFile(chatAlone, a), a, 1, edge);
    expect(shape(split)).toEqual(["[chat]", "[/a]"]);
    expect(placements(split).panes[1]?.box).toEqual(taken[edge]);
    expect(activeTab(split)).toBe(a);
    expect(chatShown(split)).toBe(true);
  }
  expect(boxes(three)).toEqual([
    [0, 0, 0.5, 1],
    [0.5, 0, 0.5, 0.5],
    [0.5, 0.5, 0.5, 0.5],
  ]);
});

test("a drop within a quarter of an edge is at the nearest, and in the middle is not", () => {
  const box = { left: 100, top: 50, width: 400, height: 200 };
  expect(placeAt(box, 190, 150)).toBe("left");
  expect(placeAt(box, 410, 150)).toBe("right");
  expect(placeAt(box, 300, 90)).toBe("top");
  expect(placeAt(box, 300, 210)).toBe("bottom");
  expect(placeAt(box, 210, 110)).toEqual({ before: null });
});

test("a divider stops where a pane on either side would get too small", () => {
  const [outer, inner] = placements(three).splits;
  if (!outer || !inner) throw new Error("expected two splits");
  expect(shareAfter(outer.split, 100, 1000)).toBeCloseTo(0.6);
  expect(shareAfter(outer.split, -1000, 1000)).toBeCloseTo(0.2);
  expect(shareAfter(outer.split, 1000, 1000)).toBeCloseTo(0.8);
  expect(shareAfter(inner.split, -1000, 800)).toBeCloseTo(0.2);
  // With no room to give, it stays.
  expect(shareAfter(outer.split, 50, 300)).toBe(0.5);
  // Two panes side by side need the room of both.
  const row = moveTab(three, b, 2, "right");
  const whole = placements(row).splits[0];
  if (!whole) throw new Error("expected a split");
  expect(shareAfter(whole.split, 1000, 1000)).toBeCloseTo(0.6);
  const resized = resizeSplit(three, outer.split.id, 0.6);
  expect(boxes(resized)[0]).toEqual([0, 0, 0.6, 1]);
});
