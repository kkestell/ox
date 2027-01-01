import { expect, test } from "bun:test";
import {
  activeTab,
  closeTab,
  enterChat,
  fileInUse,
  keepTab,
  moveTab,
  noTabs,
  openFile,
  placeAt,
  placements,
  resizeChat,
  resizeSplit,
  shareAfter,
  showSource,
  showTab,
  type Tab,
  type Tabs,
  toggleSource,
} from "../../src/web/tabs";

const [a, b, c, d] = ["/a", "/b", "/c", "/d"];

/** The tabs after opening each of `files` to stay. */
function having(...files: Tab[]) {
  return files.reduce(
    (tabs, file) => keepTab(openFile(tabs, file), file),
    noTabs,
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

/** `d` beside `a` over `b`, whose panes are 1, 2 and 4. */
const three = moveTab(moveTab(having(d, a, b), a, 1, "right"), b, 2, "bottom");

test("a file opens after the tab shown, and the next one takes its place", () => {
  expect(shape(noTabs)).toEqual([]);
  const one = openFile(noTabs, a);
  expect(shape(one)).toEqual(["[/a]"]);
  expect(ephemerals(one)).toEqual([a]);
  expect(shape(openFile(one, b))).toEqual(["[/b]"]);
  const kept = openFile(showTab(having(a, b), a), c);
  expect(shape(kept)).toEqual(["/a [/c] /b"]);
});

test("a file opens in the pane last used, and leaves the others be", () => {
  const both = openFile(showTab(openFile(three, c), d), "/e");
  expect(shape(both)).toEqual(["/d [/e]", "[/a]", "/b [/c]"]);
  expect(activeTab(both)).toBe("/e");
  expect(ephemerals(both)).toEqual(["/e", null, c]);
  const next = openFile(showTab(both, b), "/f");
  expect(shape(next)).toEqual(["/d [/e]", "[/a]", "/b [/f]"]);
  expect(ephemerals(keepTab(next, "/e"))).toEqual([null, null, "/f"]);
  expect(ephemerals(closeTab(next, "/f"))).toEqual(["/e", null, null]);
});

test("a file already open is shown where it is, and replaces nothing", () => {
  const tabs = openFile(having(a), b);
  const shown = openFile(tabs, a);
  expect(shape(shown)).toEqual(["[/a] /b"]);
  expect(ephemerals(shown)).toEqual([b]);
  expect(showTab(shown, a)).toBe(shown);
  expect(activeTab(openFile(showTab(three, d), b))).toBe(b);
});

test("a file kept stays as the next one opens", () => {
  const kept = keepTab(openFile(noTabs, a), a);
  expect(shape(openFile(kept, b))).toEqual(["/a [/b]"]);
  expect(keepTab(kept, b)).toBe(kept);
});

test("closing a tab shows the next, or else the one before", () => {
  const tabs = having(a, b, c);
  expect(shape(closeTab(showTab(tabs, b), b))).toEqual(["/a [/c]"]);
  expect(shape(closeTab(tabs, c))).toEqual(["/a [/b]"]);
  expect(shape(closeTab(tabs, a))).toEqual(["/b [/c]"]);
  const none = closeTab(having(a), a);
  expect(none.root).toBeNull();
  expect(activeTab(none)).toBeUndefined();
  expect(shape(openFile(none, b))).toEqual(["[/b]"]);
});

test("a pane left empty gives its room to the rest, and its use to the one before", () => {
  const closed = closeTab(three, b);
  expect(boxes(closed)).toEqual([
    [0, 0, 0.5, 1],
    [0.5, 0, 0.5, 1],
  ]);
  expect(activeTab(closed)).toBe(a);
  expect(boxes(closeTab(closed, a))).toEqual([[0, 0, 1, 1]]);
  expect(activeTab(closeTab(showTab(three, a), a))).toBe(d);
  const first = moveTab(having(d, a), a, 1, "left");
  expect(activeTab(closeTab(first, a))).toBe(d);
});

test("a file shows its source until it closes, wherever its tab is", () => {
  const tabs = toggleSource(openFile(having(a), b), b);
  expect([...tabs.asSource]).toEqual([b]);
  expect([...toggleSource(tabs, b).asSource]).toEqual([]);
  expect([...moveTab(tabs, b, 1, "right").asSource]).toEqual([b]);
  expect([...closeTab(tabs, a).asSource]).toEqual([b]);
  expect([...closeTab(tabs, b).asSource]).toEqual([]);
  // Another file takes its place.
  expect([...openFile(tabs, c).asSource]).toEqual([]);
  expect(activeTab(toggleSource(three, d))).toBe(d);
});

test("a file opens at lines, as source, until it opens without or closes", () => {
  const lines = { first: 3, last: 5 };
  const note = "/note.md";
  const tabs = openFile(openFile(having(a), note, lines), a, lines);
  expect([...tabs.lines]).toEqual([
    [note, lines],
    [a, lines],
  ]);
  expect([...tabs.asSource]).toEqual([note]);
  expect(toggleSource(tabs, note).lines).toEqual(tabs.lines);
  expect([...openFile(tabs, a).lines.keys()]).toEqual([note]);
  expect([...closeTab(tabs, note).lines.keys()]).toEqual([a]);
});

test("a tab moves among the tabs of any pane, and stays there", () => {
  const tabs = openFile(having(a, b), c);
  const first = moveTab(tabs, c, 1, { before: a });
  expect(shape(first)).toEqual(["[/c] /a /b"]);
  expect(ephemerals(first)).toEqual([null]);
  expect(shape(moveTab(tabs, a, 1, { before: null }))).toEqual(["/b /c [/a]"]);
  expect(shape(moveTab(three, d, 2, { before: a }))).toEqual([
    "[/d] /a",
    "[/b]",
  ]);
});

test("a move that would change nothing does nothing", () => {
  const tabs = openFile(having(a), b);
  expect(moveTab(tabs, a, 1, { before: a })).toBe(tabs);
  expect(moveTab(tabs, a, 1, { before: b })).toBe(tabs);
  expect(moveTab(tabs, b, 1, { before: null })).toBe(tabs);
  const one = having(a);
  expect(moveTab(one, a, 1, "left")).toBe(one);
  expect(moveTab(three, a, 2, "left")).toBe(three);
  // Beside the pane it is beside already, however the row was split.
  expect(moveTab(three, b, 2, "bottom")).toBe(three);
  const row = moveTab(three, b, 2, "right");
  const other = moveTab(moveTab(having(d, a, b), b, 1, "right"), a, 1, "right");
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
    const split = moveTab(having(d, a), a, 1, edge);
    expect(shape(split)).toEqual(["[/d]", "[/a]"]);
    expect(placements(split).panes[1]?.box).toEqual(taken[edge]);
    expect(activeTab(split)).toBe(a);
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

test("the chat grows until a pane beside it, or it, would get too small", () => {
  const share = (tabs: Tabs, travel: number, size = 1000) =>
    resizeChat(tabs, size / 2, travel, size).chatShare;
  const one = having(a);
  expect(share(one, 100)).toBeCloseTo(0.6);
  expect(share(one, -1000)).toBeCloseTo(0.32);
  expect(share(one, 1000)).toBeCloseTo(0.8);
  // Two panes side by side need the room of both.
  expect(share(three, 1000)).toBeCloseTo(0.6);
  // With no room to give, it stays.
  expect(share(one, 50, 300)).toBe(0.5);
  // It is as wide once files open again.
  const resized = closeTab(resizeChat(one, 500, 100, 1000), a);
  expect(openFile(resized, b).chatShare).toBeCloseTo(0.6);
});

test("the file last used is the one shown in the active pane, until the chat is used", () => {
  const open = having(a, b);
  expect(fileInUse(noTabs)).toBeUndefined();
  expect(fileInUse(open)).toBe(b);
  const chat = enterChat(open);
  expect(fileInUse(chat)).toBeUndefined();
  expect(enterChat(chat)).toBe(chat);
  expect(fileInUse(showTab(chat, b))).toBe(b);
  expect(fileInUse(openFile(chat, c))).toBe(c);
});

test("only Markdown that shows its preview turns to its source", () => {
  const open = having(a, "/b.md");
  const source = showSource(open, "/b.md");
  expect([...source.asSource]).toEqual(["/b.md"]);
  expect(showSource(source, "/b.md")).toBe(source);
  expect(showSource(open, a)).toBe(open);
  expect(showSource(open, "/c.md")).toBe(open);
});
