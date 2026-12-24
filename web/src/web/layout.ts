// What this browser remembers of the layout between visits. No DOM here:
// `store.ts` keeps it.

export type Layout = {
  /** The paths of the workspace groups the user closed. */
  collapsed: ReadonlySet<string>;
  sidebarShown: boolean;
  /** Null for the width the CSS gives it. */
  sidebarWidth: number | null;
  /** Whether a session shows its shell commands beside its transcript, given room. */
  processesShown: boolean;
  /** Null for the width the CSS gives it. */
  processesWidth: number | null;
};

type Saved = Omit<Layout, "collapsed"> & { collapsed: string[] };

/** The layout `text`, from `serializeLayout`, holds, or the first one without it. */
export function parseLayout(text: string | null): Layout {
  if (text === null) {
    return {
      collapsed: new Set(),
      sidebarShown: true,
      sidebarWidth: null,
      processesShown: false,
      processesWidth: null,
    };
  }
  const saved = JSON.parse(text) as Saved;
  return { ...saved, collapsed: new Set(saved.collapsed) };
}

export function serializeLayout({
  collapsed,
  sidebarShown,
  sidebarWidth,
  processesShown,
  processesWidth,
}: Layout) {
  const saved: Saved = {
    collapsed: [...collapsed],
    sidebarShown,
    sidebarWidth,
    processesShown,
    processesWidth,
  };
  return JSON.stringify(saved);
}
