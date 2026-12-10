import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Cause, transcriptFollow } from "./follow.ts";
import { extendRows, firstRow } from "./rowWindow.ts";
import type { RowKey } from "./transcript.ts";

function leadingRow(rows: HTMLCollection, edge: number) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].getBoundingClientRect().bottom <= edge) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function useTranscriptFollow(open: ReadonlySet<RowKey>, count: number) {
  const viewport = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const apply = useRef<(cause: Cause) => void>(undefined);
  const [show, setShow] = useState(false);
  const [retained, setFirst] = useState(() => firstRow(count));
  const first = firstRow(count, retained);
  if (first !== retained) setFirst(first);
  const [painted, setPainted] = useState(first);
  useEffect(() => {
    if (painted === first) return;
    // A keyboard scroll that arrives before a frame draws the new rows can stop at the
    // old top. The first callback runs before that frame; the second, after it.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPainted(first));
    });
    return () => cancelAnimationFrame(frame);
  }, [first, painted]);
  const committed = useRef({ open, first });
  useLayoutEffect(() => {
    const el = viewport.current!;
    const list = content.current!;
    const follow = transcriptFollow();
    let hidden = false;
    let shown = false;
    let passage: { ordinal: number; below: number } | undefined;
    const measure = (cause: Cause) => {
      const height = el.clientHeight;
      if (!height) {
        hidden = true;
        return;
      }
      const edge = el.getBoundingClientRect().top;
      const start = committed.current.first;
      const end = list.getBoundingClientRect().bottom;
      const below = (row: Element | null) => (row ? end - row.getBoundingClientRect().top : 0);
      const growthBelow = passage ? below(list.children.item(passage.ordinal - start)) - passage.below : 0;
      const minTop = height - el.scrollHeight;
      const { write, show } = follow.measure(
        { height, width: el.clientWidth, minTop, top: el.scrollTop },
        hidden ? "reveal" : cause,
        growthBelow,
      );
      hidden = false;
      if (write !== undefined) {
        el.scrollTop = write;
        follow.recordWrite(el.scrollTop);
      }
      if (show !== shown) {
        shown = show;
        setShow(show);
      }
      const index = leadingRow(list.children, edge);
      const row = list.children.item(index);
      passage = row
        ? { ordinal: start + index, below: list.getBoundingClientRect().bottom - row.getBoundingClientRect().top }
        : undefined;
      const next = extendRows(start, el.scrollTop - minTop, height);
      if (next < start) setFirst(next);
    };
    apply.current = measure;
    const sample = () => measure("measure");
    sample();
    el.addEventListener("scroll", sample);
    const observer = new ResizeObserver(sample);
    observer.observe(el);
    observer.observe(list);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", sample);
      apply.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    const last = committed.current;
    committed.current = { open, first };
    if (open !== last.open || first !== last.first) apply.current?.(open !== last.open ? "disclosure" : "measure");
  }, [first, open]);
  return { viewport, content, first, show, busy: first !== painted, jump: () => apply.current?.("jump") };
}
