import { expect, it } from "vitest";
import {
  chatShown,
  closeTab,
  decodeTabs,
  dropEdge,
  encodeTabs,
  focusedTab,
  initialTabs,
  keepTab,
  moveTab,
  panes,
  placements,
  ratioAfter,
  resizeSplit,
  type Split,
  showTab,
} from "./tabs.ts";

const a = "file:a";
const b = "file:b";
const c = "image:c";
const first = showTab(initialTabs, a);
const pair = showTab(keepTab(first, a), b);
const separate = moveTab(pair, b, pair.focused, "bottom");

it("opens beside chat, replaces the preview in place and selects open tabs without replacing it", () => {
  expect(first.root).toMatchObject({
    axis: "x",
    ratio: 50,
    children: [initialTabs.root, { id: first.focused, tabs: [a], active: a }],
  });
  expect(first.preview).toBe(a);
  expect(keepTab(first, b)).toBe(first);
  expect(showTab(first, b)).toEqual(showTab(initialTabs, b));
  expect(panes(pair.root)[1]).toMatchObject({ tabs: [a, b], active: b });
  const selected = showTab(pair, a);
  expect(selected.preview).toBe(b);
  expect(focusedTab(selected)).toBe(a);
  expect(showTab(selected, a)).toBe(selected);
  expect(panes(showTab(selected, c).root)[1]).toMatchObject({ tabs: [a, c], active: c });
  expect(focusedTab(showTab(separate, a))).toBe(a);
  expect(focusedTab(showTab(separate, "chat"))).toBe("chat");
});

it("prefers the focused non-chat pane, otherwise the first non-chat pane", () => {
  expect(panes(showTab(separate, c).root).map((p) => p.tabs)).toEqual([["chat"], [a], [b, c]]);
  expect(panes(showTab(showTab(separate, "chat"), c).root).map((p) => p.tabs)).toEqual([["chat"], [a, c], [b]]);
});

it("closes to a neighbor, prunes empty panes and returns to chat if focus was lost", () => {
  expect(closeTab(pair, "chat")).toBe(pair);
  expect(closeTab(pair, b)).toEqual(keepTab(first, a));
  expect(focusedTab(closeTab(showTab(pair, a), a))).toBe(b);
  expect(closeTab(first, a)).toMatchObject({
    root: initialTabs.root,
    focused: initialTabs.focused,
    preview: undefined,
  });
  expect(focusedTab(closeTab(separate, b))).toBe("chat");
  expect(focusedTab(closeTab(separate, a))).toBe(b);
});

it("stacks, reorders and keeps moved tabs, even when the chat moves", () => {
  expect(moveTab(first, a, first.focused, "left")).toBe(first);
  const stacked = moveTab(pair, "chat", pair.focused, "center", b);
  expect(stacked.root).toMatchObject({ tabs: [a, "chat", b], active: "chat" });
  expect(stacked.focused).toBe(pair.focused);
  const end = moveTab(stacked, a, stacked.focused, "center");
  expect(end.root).toMatchObject({ tabs: ["chat", b, a], active: a });
  expect(chatShown(end)).toBe(false);
  expect(chatShown(showTab(end, "chat"))).toBe(true);
  const moved = moveTab(pair, b, initialTabs.focused, "center");
  expect(moved.preview).toBeUndefined();
  expect(focusedTab(moved)).toBe(b);
});

it.each([
  ["left", "x", 0],
  ["right", "x", 1],
  ["top", "y", 0],
  ["bottom", "y", 1],
] as const)("splits at the %s", (edge, axis, index) => {
  const moved = moveTab(first, a, initialTabs.focused, edge);
  const split = moved.root as Split;
  expect(split.axis).toBe(axis);
  expect(split.children[index]).toEqual({ id: moved.focused, tabs: [a], active: a });
  expect(split.children[1 - index]).toEqual(initialTabs.root);
  expect(moved.preview).toBeUndefined();
});

it("places nested panes relative to their own split", () => {
  const layout = resizeSplit(separate, separate.root.id, 35);
  const placed = placements(layout.root).filter(({ node }) => "tabs" in node);
  expect(placed.map(({ bounds }) => bounds)).toEqual([
    { left: 0, top: 0, width: 35, height: 100 },
    { left: 35, top: 0, width: 65, height: 50 },
    { left: 35, top: 50, width: 65, height: 50 },
  ]);
});

it("clamps the first child's percentage and locates drops relative to the pane", () => {
  expect(ratioAfter(50, 10, 200)).toBe(55);
  for (const [amount, ratio] of [
    [-100, 15],
    [100, 85],
  ]) {
    expect(ratioAfter(50, amount, 100)).toBe(ratio);
    expect(resizeSplit(first, first.root.id, amount).root).toMatchObject({ ratio });
  }
  const edge = (clientX: number, clientY: number) =>
    dropEdge({ left: 10, top: 20, width: 200, height: 100 }, { clientX, clientY });
  expect(edge(61, 46)).toBe("center");
  expect(edge(45, 70)).toBe("left");
  expect(edge(190, 70)).toBe("right");
  expect(edge(110, 40)).toBe("top");
  expect(edge(110, 100)).toBe("bottom");
});

it("round trips layouts and drops only malformed entries", () => {
  const layouts = new Map([
    ["one", pair],
    ["two", separate],
  ]);
  expect(decodeTabs(encodeTabs(layouts))).toEqual(layouts);
  expect(decodeTabs("{").size).toBe(0);
  const split = first.root as Split;
  const [chat, file] = split.children;
  const invalid = [
    ...[
      null,
      file,
      { ...split, children: [chat] },
      { ...split, axis: "z" },
      { ...split, ratio: null },
      { ...split, children: [chat, { ...file, id: chat.id }] },
      { ...split, children: [chat, { ...file, tabs: [a, a] }] },
      { ...split, children: [chat, { ...file, active: b }] },
      { ...split, children: [chat, { ...file, tabs: ["chat"], active: "chat" }] },
    ].map((root) => ({ ...first, root })),
    { ...first, focused: split.id },
    { ...first, preview: "chat" },
    { ...first, preview: b },
    { ...first, nextId: split.id },
  ];
  for (const bad of invalid) expect([...decodeTabs(JSON.stringify({ bad, good: pair }))]).toEqual([["good", pair]]);
  expect(
    decodeTabs(JSON.stringify({ one: { ...first, root: { ...split, ratio: 5 } } })).get("one")?.root,
  ).toMatchObject({ ratio: 15 });
});
