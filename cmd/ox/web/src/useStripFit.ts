import { useCallback, useState } from "react";
import { type StripFit, stripFit } from "./stripFit.ts";

const width = (element: Element) => element.getBoundingClientRect().width;
const gap = (element: Element) => Number.parseFloat(getComputedStyle(element).columnGap) || 0;

export function useStripFit() {
  const [fit, setFit] = useState<StripFit>("full");
  const ref = useCallback((row: HTMLElement | null) => {
    if (!row) return;
    const update = () => {
      // Measure the complete strip. A hidden label need not free its whole
      // width: the meter still reserves a minimum touch target.
      const current = row.dataset.fit;
      row.dataset.fit = "full";
      const style = getComputedStyle(row);
      const available =
        row.clientWidth - Number.parseFloat(style.paddingInlineStart) - Number.parseFloat(style.paddingInlineEnd);
      const children = [...row.children];
      let full = children.reduce((sum, child) => sum + width(child), 0) + gap(row) * (children.length - 1);
      for (const text of row.querySelectorAll("[data-fit-truncates]")) full += text.scrollWidth - text.clientWidth;
      const label = row.querySelector('[data-fit-part="effort"]');
      const effort = label ? width(label) + gap(label.parentElement!) : 0;
      row.dataset.fit = current;
      setFit(stripFit(available, full, effort));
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
