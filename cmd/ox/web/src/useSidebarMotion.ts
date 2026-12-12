import { type AnimationEvent, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Drafts } from "./drafts.ts";
import type { Workspace } from "./protocol.ts";
import { type Collapsed, type Section, sidebarRuns } from "./sidebar.ts";

// useSidebarMotion lays out the sidebar's groups while a change of layout
// animates, and settles on the new layout when an opening or closing block's
// animation ends, or is cancelled, as hiding the sidebar does. Settling moves
// an opened block's rows out of its wrapper, so a row holding focus is
// remounted; the same button in the new row takes the focus back.
export function useSidebarMotion(
  listing: readonly Workspace[],
  section: Section,
  collapsed: Collapsed,
  closedFamilies: ReadonlySet<string>,
  drafts: Drafts,
) {
  // change holds the change of layout the rows are animating, from equal to
  // to once the rows settle.
  let [change, setChange] = useState(() => {
    const layout = { collapsed, closedFamilies };
    return { from: layout, to: layout };
  });
  if (change.to.collapsed !== collapsed || change.to.closedFamilies !== closedFamilies) {
    change = { from: change.to, to: { collapsed, closedFamilies } };
    setChange(change);
  }
  const settle = useCallback(() => setChange(({ to }) => ({ from: to, to })), []);
  const { from, to } = change;
  const { groups, moving } = useMemo(
    () => sidebarRuns(listing, section, from, to, drafts),
    [listing, section, from, to, drafts],
  );
  if (from !== to && !moving) settle();

  const container = useRef<HTMLDivElement>(null);
  const refocus = useRef<{ row: string; button: number }>(undefined);
  const ended = useCallback(
    (event: AnimationEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return;
      const active = document.activeElement;
      const item = active && event.currentTarget.contains(active) && active.closest<HTMLElement>("li[data-row]");
      if (item) {
        refocus.current = {
          row: item.dataset.row!,
          button: [...item.querySelectorAll("button")].indexOf(active as HTMLButtonElement),
        };
      }
      settle();
    },
    [settle],
  );
  useLayoutEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = undefined;
    container.current
      ?.querySelector(`li[data-row="${CSS.escape(target.row)}"]`)
      ?.querySelectorAll("button")
      [target.button]?.focus();
  });
  return { groups, container, ended };
}
