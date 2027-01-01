// What this browser remembers of the layout between visits. No DOM here:
// `store.ts` keeps it.

import type { Panel } from "./route";

export type Layout = {
  /** The keys of the groups the user closed. */
  collapsed: ReadonlySet<string>;
  sidebarShown: boolean;
  /** Null for the width the CSS gives it. */
  sidebarWidth: number | null;
  /** What a session shows beside its transcript, given room. */
  panel: Panel | null;
  /** Null for the width the CSS gives it. */
  filesWidth: number | null;
  /** Null for the width the CSS gives it. */
  changesWidth: number | null;
  /** Null for the width the CSS gives it. */
  processesWidth: number | null;
  /** Whether the lines of files wrap, or null until the user chooses. */
  wrap: boolean | null;
};

type Saved = Omit<Layout, "collapsed"> & { collapsed: string[] };

const first: Saved = {
  collapsed: [],
  sidebarShown: true,
  sidebarWidth: null,
  panel: null,
  filesWidth: null,
  changesWidth: null,
  processesWidth: null,
  wrap: null,
};

/** Whether the lines of files wrap: as the user chose, or else on a phone. */
export const wraps = ({ wrap, onePane }: Layout & { onePane: boolean }) =>
  wrap ?? onePane;

/** Where the layout keeps how wide each panel is. */
export const panelWidths = {
  files: "filesWidth",
  changes: "changesWidth",
  processes: "processesWidth",
} as const;

/** The layout `text`, from `serializeLayout`, holds, or the first one without it. */
export function parseLayout(text: string | null): Layout {
  const saved = { ...first, ...(JSON.parse(text ?? "{}") as Partial<Saved>) };
  return { ...saved, collapsed: new Set(saved.collapsed) };
}

export function serializeLayout({
  collapsed,
  sidebarShown,
  sidebarWidth,
  panel,
  filesWidth,
  changesWidth,
  processesWidth,
  wrap,
}: Layout) {
  const saved: Saved = {
    collapsed: [...collapsed],
    sidebarShown,
    sidebarWidth,
    panel,
    filesWidth,
    changesWidth,
    processesWidth,
    wrap,
  };
  return JSON.stringify(saved);
}
