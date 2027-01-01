import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type Cause, transcriptFollow } from "./follow";

/** The index of the first of `rows` whose bottom is below `edge`. */
export function leadingRow(rows: HTMLCollection, edge: number) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((rows[mid]?.getBoundingClientRect().bottom ?? 0) <= edge) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Scrolls `box` to `part` of its content, in the middle if there is room. */
export function scrollToShow(box: Element, part: Element | Range) {
  const { top, height } = part.getBoundingClientRect();
  const above = Math.max(0, (box.clientHeight - height) / 2);
  box.scrollTop += top - box.getBoundingClientRect().top - above;
}

/**
 * Keeps a transcript following its end while the reader is there, holds the
 * reader's row still while it is not, and calls `onNearStart` at each change
 * while the reader is near the first row, for older ones to go before it.
 * Attach `viewport` to the scrolling box and `content` to the element whose
 * children are the rows. Call `disclosed` once a row the reader opened or
 * closed has changed in the DOM.
 */
export function useTranscriptFollow(onNearStart: () => void) {
  const viewport = useRef<HTMLElement>(null);
  const content = useRef<HTMLOListElement>(null);
  const apply = useRef<(cause: Cause) => void>(undefined);
  const [show, setShow] = useState(false);
  const disclosed = useCallback(() => apply.current?.("disclosure"), []);
  const jump = useCallback(() => apply.current?.("jump"), []);
  const stay = useCallback(() => apply.current?.("seek"), []);
  const reveal = useCallback((part: Element | Range) => {
    if (viewport.current) scrollToShow(viewport.current, part);
    apply.current?.("seek");
  }, []);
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
      const { write, show, nearStart } = follow.measure(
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
      if (nearStart) onNearStart();
    };
    apply.current = measure;
    const sample = () => measure("measure");
    sample();
    box.addEventListener("scroll", sample);
    // Every row, and not just the list: one row can grow as much as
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
  }, [onNearStart]);
  return {
    viewport,
    content,
    /** Whether the reader is away from the end. */
    show,
    jump,
    /** Scrolls to a part of the content, and stays there. */
    reveal,
    /** Has the reader stay where they are as entries come. */
    stay,
    disclosed,
  };
}
