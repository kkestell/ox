import type { PreviewView, SessionView } from "./route.ts";

type PreviewId = `file:${string}` | `image:${string}`;
export type TabId = "chat" | PreviewId;
export type Pane = { readonly id: number; readonly tabs: readonly TabId[]; readonly active: TabId };
export type Split = {
  readonly id: number;
  readonly axis: "x" | "y";
  readonly ratio: number;
  readonly children: readonly [TabNode, TabNode];
};
export type TabNode = Pane | Split;
export type TabLayout = {
  readonly root: TabNode;
  readonly focused: number;
  readonly preview?: PreviewId;
  readonly nextId: number;
};
export type Edge = "center" | "left" | "right" | "top" | "bottom";
export const initialTabs: TabLayout = { root: { id: 1, tabs: ["chat"], active: "chat" }, focused: 1, nextId: 2 };

export function viewTab(view: SessionView): TabId | undefined {
  switch (view.kind) {
    case "detail":
      return "chat";
    case "file":
      return `file:${view.path}`;
    case "image":
      return `image:${view.image_id}`;
    default:
      return undefined;
  }
}

export function tabView(tab: PreviewId): PreviewView;
export function tabView(tab: TabId): PreviewView | { kind: "detail" };
export function tabView(tab: TabId): SessionView {
  if (tab === "chat") return { kind: "detail" };
  return tab.startsWith("file:") ? { kind: "file", path: tab.slice(5) } : { kind: "image", image_id: tab.slice(6) };
}

export const panes = (node: TabNode): Pane[] => ("tabs" in node ? [node] : node.children.flatMap(panes));
export const findPane = (root: TabNode, tab: TabId) => panes(root).find((pane) => pane.tabs.includes(tab));
export const focusedTab = ({ root, focused }: TabLayout) => panes(root).find((pane) => pane.id === focused)!.active;
export const chatShown = ({ root }: TabLayout) => findPane(root, "chat")!.active === "chat";

// Deleting a leaf also removes its parent split, promoting its sibling.
function change(node: TabNode, id: number, update: (node: TabNode) => TabNode | undefined): TabNode | undefined {
  if (node.id === id) return update(node);
  if ("tabs" in node) return node;
  const [a, b] = node.children;
  const first = change(a, id, update);
  const second = change(b, id, update);
  if (first === a && second === b) return node;
  return first && second ? { ...node, children: [first, second] } : (first ?? second);
}

function activate(layout: TabLayout, pane: Pane, active: TabId, tabs = pane.tabs): TabLayout {
  if (pane.active === active && tabs === pane.tabs && pane.id === layout.focused) return layout;
  return { ...layout, focused: pane.id, root: change(layout.root, pane.id, () => ({ ...pane, active, tabs }))! };
}

function split(layout: TabLayout, pane: Pane, tab: TabId, edge: Exclude<Edge, "center">): TabLayout {
  const added: Pane = { id: layout.nextId, tabs: [tab], active: tab };
  const root = change(layout.root, pane.id, () => ({
    id: added.id + 1,
    axis: edge === "left" || edge === "right" ? "x" : "y",
    ratio: 50,
    children: edge === "left" || edge === "top" ? [added, pane] : [pane, added],
  }))!;
  return { ...layout, root, focused: added.id, nextId: added.id + 2 };
}

export function showTab(layout: TabLayout, tab: TabId): TabLayout {
  const open = findPane(layout.root, tab);
  if (open) return activate(layout, open, tab);
  if (tab === "chat") return layout;
  const next = { ...layout, preview: tab };
  if (layout.preview) {
    const pane = findPane(layout.root, layout.preview)!;
    return activate(
      next,
      pane,
      tab,
      pane.tabs.map((id) => (id === layout.preview ? tab : id)),
    );
  }
  const files = panes(layout.root).filter((pane) => !pane.tabs.includes("chat"));
  const pane = files.find((p) => p.id === layout.focused) ?? files[0];
  return pane
    ? activate(next, pane, tab, [...pane.tabs, tab])
    : split(next, findPane(layout.root, "chat")!, tab, "right");
}

export const keepTab = (layout: TabLayout, tab: TabId): TabLayout =>
  layout.preview === tab ? { ...layout, preview: undefined } : layout;

function remove(layout: TabLayout, pane: Pane, tab: TabId): TabLayout {
  const tabs = pane.tabs.filter((id) => id !== tab);
  const active = pane.active === tab ? tabs[Math.min(pane.tabs.indexOf(tab), tabs.length - 1)] : pane.active;
  const root = change(layout.root, pane.id, () => (tabs.length ? { ...pane, tabs, active } : undefined))!;
  return { ...keepTab(layout, tab), root };
}

export function closeTab(layout: TabLayout, tab: TabId): TabLayout {
  const pane = findPane(layout.root, tab);
  if (!pane || tab === "chat") return layout;
  const next = remove(layout, pane, tab);
  return pane.id === layout.focused && pane.tabs.length === 1
    ? { ...next, focused: findPane(next.root, "chat")!.id }
    : next;
}

export function moveTab(layout: TabLayout, tab: TabId, paneId: number, edge: Edge, before?: TabId): TabLayout {
  const source = findPane(layout.root, tab);
  if (!source || !panes(layout.root).some((pane) => pane.id === paneId)) return layout;
  if (source.id === paneId && (source.tabs.length === 1 || (edge === "center" && before === tab))) return layout;
  const next = remove(layout, source, tab);
  const pane = panes(next.root).find((p) => p.id === paneId)!;
  if (edge !== "center") return split(next, pane, tab, edge);
  const tabs = [...pane.tabs];
  const index = before ? tabs.indexOf(before) : -1;
  tabs.splice(index < 0 ? tabs.length : index, 0, tab);
  return activate(next, pane, tab, tabs);
}

type Bounds = { left: number; top: number; width: number; height: number };

// Render the tree as siblings so splitting or pruning a pane doesn't remount
// the chat or reset the scroll positions in surviving panes.
export function placements(root: TabNode) {
  const result: { node: TabNode; bounds: Bounds }[] = [];
  function place(node: TabNode, bounds: Bounds) {
    if ("tabs" in node) {
      result.push({ node, bounds });
      return;
    }
    const size = node.axis === "x" ? "width" : "height";
    const start = node.axis === "x" ? "left" : "top";
    const first = (bounds[size] * node.ratio) / 100;
    place(node.children[0], { ...bounds, [size]: first });
    result.push({ node, bounds });
    place(node.children[1], { ...bounds, [start]: bounds[start] + first, [size]: bounds[size] - first });
  }
  place(root, { left: 0, top: 0, width: 100, height: 100 });
  return result;
}

export const minRatio = 15;
export const maxRatio = 85;
const clamp = (ratio: number) => Math.max(minRatio, Math.min(maxRatio, ratio));
export const ratioAfter = (start: number, travel: number, size: number) => clamp(start + (100 * travel) / size);
export function resizeSplit(layout: TabLayout, id: number, ratio: number): TabLayout {
  const root = change(layout.root, id, (node) =>
    "axis" in node && node.ratio !== clamp(ratio) ? { ...node, ratio: clamp(ratio) } : node,
  )!;
  return root === layout.root ? layout : { ...layout, root };
}

export function dropEdge(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  point: { clientX: number; clientY: number },
): Edge {
  const x = (point.clientX - rect.left) / rect.width;
  const y = (point.clientY - rect.top) / rect.height;
  const nearest = Math.min(x, 1 - x, y, 1 - y);
  if (nearest > 0.25) return "center";
  if (nearest === x) return "left";
  if (nearest === 1 - x) return "right";
  return nearest === y ? "top" : "bottom";
}

export const tabsKey = "ox.tabs";
export const encodeTabs = (layouts: ReadonlyMap<string, TabLayout>) => JSON.stringify(Object.fromEntries(layouts));
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const tabId = (value: unknown): value is TabId =>
  typeof value === "string" && (value === "chat" || /^(file|image):.+/s.test(value));

function decodeLayout(value: unknown): TabLayout | undefined {
  if (!record(value)) return;
  const ids = new Set<number>();
  const tabs = new Set<TabId>();
  function decodeNode(node: unknown): TabNode | undefined {
    if (!record(node)) return;
    const { id, active, axis, ratio, children } = node;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || ids.has(id)) return;
    ids.add(id);
    if (Array.isArray(node.tabs)) {
      if (children !== undefined || !tabId(active) || !node.tabs.includes(active)) return;
      for (const tab of node.tabs) {
        if (!tabId(tab) || tabs.has(tab)) return;
        tabs.add(tab);
      }
      return { id, tabs: node.tabs, active };
    }
    if (
      (axis !== "x" && axis !== "y") ||
      typeof ratio !== "number" ||
      !Number.isFinite(ratio) ||
      !Array.isArray(children) ||
      children.length !== 2
    )
      return;
    const a = decodeNode(children[0]);
    const b = decodeNode(children[1]);
    if (!a || !b) return;
    return { id, axis, ratio: clamp(ratio), children: [a, b] };
  }
  const root = decodeNode(value.root);
  const { focused, preview, nextId } = value;
  if (!root || !tabs.has("chat") || typeof focused !== "number" || !panes(root).some((pane) => pane.id === focused))
    return;
  if (typeof nextId !== "number" || !Number.isSafeInteger(nextId) || nextId <= Math.max(...ids)) return;
  if (preview !== undefined && (!tabId(preview) || preview === "chat" || !tabs.has(preview))) return;
  return { root, focused, preview, nextId };
}

export function decodeTabs(raw: string | null): Map<string, TabLayout> {
  const layouts = new Map<string, TabLayout>();
  if (!raw) return layouts;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return layouts;
  }
  if (record(parsed))
    for (const [id, value] of Object.entries(parsed)) {
      const layout = decodeLayout(value);
      if (layout) layouts.set(id, layout);
    }
  return layouts;
}
