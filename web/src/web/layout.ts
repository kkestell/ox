// What this browser remembers of the layout between visits. No DOM here: the
// store keeps it through `storage.ts`.

export type Layout = {
  /** The paths of the workspace groups the user closed. */
  collapsed: ReadonlySet<string>;
  sidebarShown: boolean;
  /** Null for the width the CSS gives it. */
  sidebarWidth: number | null;
  /** Whether a session shows its shell commands beside its conversation. */
  processesShown: boolean;
  /** Null for the width the CSS gives it. */
  processesWidth: number | null;
};

/** The layout `text` holds, with defaults for anything missing or malformed. */
export function parseLayout(text: string | null | undefined): Layout {
  const fallback: Layout = {
    collapsed: new Set(),
    sidebarShown: true,
    sidebarWidth: null,
    processesShown: false,
    processesWidth: null,
  };
  let saved: {
    collapsed?: unknown;
    sidebarShown?: unknown;
    sidebarWidth?: unknown;
    processesShown?: unknown;
    processesWidth?: unknown;
  };
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    if (typeof value !== "object" || value === null) return fallback;
    saved = value;
  } catch {
    return fallback;
  }
  return {
    collapsed: Array.isArray(saved.collapsed)
      ? new Set(
          saved.collapsed.filter(
            (path): path is string => typeof path === "string",
          ),
        )
      : fallback.collapsed,
    sidebarShown:
      typeof saved.sidebarShown === "boolean"
        ? saved.sidebarShown
        : fallback.sidebarShown,
    sidebarWidth:
      typeof saved.sidebarWidth === "number" ? saved.sidebarWidth : null,
    processesShown:
      typeof saved.processesShown === "boolean"
        ? saved.processesShown
        : fallback.processesShown,
    processesWidth:
      typeof saved.processesWidth === "number" ? saved.processesWidth : null,
  };
}

export function serializeLayout({
  collapsed,
  sidebarShown,
  sidebarWidth,
  processesShown,
  processesWidth,
}: Layout) {
  return JSON.stringify({
    collapsed: [...collapsed],
    sidebarShown,
    sidebarWidth,
    processesShown,
    processesWidth,
  });
}
