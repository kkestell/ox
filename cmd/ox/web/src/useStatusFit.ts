import { useCallback, useState } from "react";
import { type StatusFit, statusFit } from "./statusFit.ts";

const width = (element: Element) => element.getBoundingClientRect().width;
const gap = (element: Element) => Number.parseFloat(getComputedStyle(element).columnGap) || 0;

// useStatusFit picks the composer status row's fit; ref goes on the row. The
// row marks each part it can give up with data-fit-part ("reset" or
// "effort"), kept measurable while hidden, and the text that truncates with
// data-fit-truncates.
export function useStatusFit() {
  const [fit, setFit] = useState<StatusFit>("full");
  const ref = useCallback((row: HTMLElement | null) => {
    if (!row) return;
    const update = () => {
      const style = getComputedStyle(row);
      const available =
        row.clientWidth - Number.parseFloat(style.paddingInlineStart) - Number.parseFloat(style.paddingInlineEnd);
      const children = [...row.children];
      let shown = children.reduce((sum, child) => sum + width(child), 0) + gap(row) * (children.length - 1);
      for (const text of row.querySelectorAll("[data-fit-truncates]")) shown += text.scrollWidth - text.clientWidth;
      const part = (name: string) =>
        [...row.querySelectorAll(`[data-fit-part="${name}"]`)].reduce(
          (sum, piece) => sum + width(piece) + gap(piece.parentElement!),
          0,
        );
      const reset = part("reset");
      const effort = part("effort");
      setFit((fit) => {
        const full = shown + (fit === "full" ? 0 : reset) + (fit === "no-effort" ? effort : 0);
        return statusFit(available, full, reset);
      });
    };
    const resizes = new ResizeObserver(update);
    // observe watches the row and everything in it, again whenever its
    // elements change.
    const observe = () => {
      resizes.disconnect();
      resizes.observe(row);
      for (const element of row.querySelectorAll("*")) resizes.observe(element);
    };
    const mutations = new MutationObserver(observe);
    mutations.observe(row, { childList: true, subtree: true });
    observe();
    return () => {
      mutations.disconnect();
      resizes.disconnect();
    };
  }, []);
  return { ref, fit };
}
