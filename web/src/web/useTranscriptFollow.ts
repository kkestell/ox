import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type Cause, transcriptFollow } from "./follow";
import { extendRows, firstRow } from "./rowWindow";

/** The index of the first of `rows` whose bottom is below `edge`. */
function leadingRow(rows: HTMLCollection, edge: number) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((rows[mid]?.getBoundingClientRect().bottom ?? 0) <= edge) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Keeps a transcript of `count` rows following its end while the reader is
 * there, holds the reader's row still while it is not, and mounts older rows
 * as the reader nears them. Attach `viewport` to the scrolling box and
 * `content` to the element whose children are the mounted rows, from
 * `first` on. Call `disclosed` once a row the reader opened or closed has
 * changed in the DOM.
 */
export function useTranscriptFollow(count: number) {
  const viewport = useRef<HTMLElement>(null);
  const content = useRef<HTMLOListElement>(null);
  const apply = useRef<(cause: Cause) => void>(undefined);
  const [show, setShow] = useState(false);
  // A history only grows while shown, so only the reader moves this.
  const [first, setFirst] = useState(() => firstRow(count));
  const committed = useRef(first);
  const disclosed = useCallback(() => apply.current?.("disclosure"), []);
  useLayoutEffect(() => {
    const box = viewport.current;
    const list = content.current;
    if (!box || !list) return;
    const follow = transcriptFollow();
    let hidden = false;
    /** The row at the top of the box, and how far its top is from the end. */
    let passage: { row: Element; below: number } | undefined;
    const below = (row: Element) =>
      list.getBoundingClientRect().bottom - row.getBoundingClientRect().top;
    const measure = (cause: Cause) => {
      const height = box.clientHeight;
      if (!height) {
        hidden = true;
        return;
      }
      const growthBelow = passage ? below(passage.row) - passage.below : 0;
      const minTop = height - box.scrollHeight;
      const { write, show } = follow.measure(
        { height, width: box.clientWidth, minTop, top: box.scrollTop },
        hidden ? "reveal" : cause,
        growthBelow,
      );
      hidden = false;
      if (write !== undefined) {
        box.scrollTop = write;
        follow.recordWrite(box.scrollTop);
      }
      setShow(show);
      // Measured after the write: the list has moved with the scroll.
      const edge = box.getBoundingClientRect().top;
      const row = list.children.item(leadingRow(list.children, edge));
      passage = row ? { row, below: below(row) } : undefined;
      const next = extendRows(
        committed.current,
        box.scrollTop - minTop,
        height,
      );
      if (next < committed.current) setFirst(next);
    };
    apply.current = measure;
    const sample = () => measure("measure");
    sample();
    box.addEventListener("scroll", sample);
    // Every mounted row, and not just the list: one row can grow as much as
    // another shrinks, moving the reader's row without resizing the list.
    // Border boxes, so padding and borders count as well as content.
    const observer = new ResizeObserver(sample);
    const watch = (element: Element) =>
      observer.observe(element, { box: "border-box" });
    watch(box);
    watch(list);
    for (const row of list.children) watch(row);
    const rows = new MutationObserver((records) => {
      for (const { addedNodes, removedNodes } of records) {
        for (const row of removedNodes) observer.unobserve(row as Element);
        for (const row of addedNodes) watch(row as Element);
      }
    });
    rows.observe(list, { childList: true });
    return () => {
      rows.disconnect();
      observer.disconnect();
      box.removeEventListener("scroll", sample);
      apply.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    if (first === committed.current) return;
    committed.current = first;
    apply.current?.("measure");
  }, [first]);
  return {
    viewport,
    content,
    first,
    /** Whether the reader is away from the end. */
    show,
    jump: () => apply.current?.("jump"),
    disclosed,
  };
}
