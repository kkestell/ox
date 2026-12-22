import { useLayoutEffect, useRef, useState } from "react";
import { keyStep, type Range, widthAfter, widthRange } from "./geometry";
import styles from "./ResizeHandle.module.css";

/** An element's rendered width and the bounds its CSS gives it. */
function span(element: HTMLElement) {
  const style = getComputedStyle(element);
  return {
    width: element.getBoundingClientRect().width,
    min: parseFloat(style.minWidth) || 0,
    max: parseFloat(style.maxWidth) || Infinity,
  };
}

/** Which side of the window a column is on, and so of its splitter. */
type Side = "start" | "end";

/**
 * The column a splitter resizes and the detail across from it. Both are in
 * the document whenever the splitter is, unlike refs, which React attaches
 * one element at a time.
 */
function panes(handle: HTMLElement, side: Side) {
  const before = handle.previousElementSibling;
  const after = handle.nextElementSibling;
  const [column, detail] = side === "start" ? [before, after] : [after, before];
  if (!(column instanceof HTMLElement && detail instanceof HTMLElement)) {
    throw new Error("A splitter sits between two panes");
  }
  return { column, detail };
}

/**
 * A focusable splitter between a column and the detail beside it. It resizes
 * the column by drag or arrow keys, leaving the detail at least its minimum
 * width. The column is before it on the `start` side, after it on the `end`.
 */
export function ResizeHandle({
  label,
  controls,
  side = "start",
  onResize,
}: {
  label: string;
  /** The id of the column it resizes. */
  controls: string;
  side?: Side;
  onResize: (width: number) => void;
}) {
  /** How much rightward travel widens the column. */
  const grows = side === "start" ? 1 : -1;
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; start: number; range: Range }>(null);
  const begin = (handle: HTMLElement) => {
    const { column, detail } = panes(handle, side);
    const own = span(column);
    return { start: own.width, range: widthRange(own, span(detail)) };
  };
  // The width and the range a resize may give it, as laid out, in pixels.
  const [value, setValue] = useState({ now: 0, min: 0, max: 0 });
  useLayoutEffect(() => {
    const handle = ref.current;
    if (!handle) return;
    const { column: own, detail: other } = panes(handle, side);
    const measure = () => {
      const width = span(own);
      const range = widthRange(width, span(other));
      const next = {
        now: Math.round(width.width),
        min: Math.round(range.min),
        max: Math.round(range.max),
      };
      setValue((last) =>
        last.now === next.now && last.min === next.min && last.max === next.max
          ? last
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(own);
    observer.observe(other);
    return () => observer.disconnect();
  }, [side]);
  return (
    // A window splitter is a focusable separator, which <hr> is not.
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={value.now}
      aria-valuemin={value.min}
      aria-valuemax={value.max}
      className={styles.handle}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const started = begin(event.currentTarget);
        // Preventing the default keeps text from selecting, and focus with it.
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { from: event.clientX, ...started };
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (d) {
          onResize(
            widthAfter(d.start, grows * (event.clientX - d.from), d.range),
          );
        }
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const travel = { ArrowLeft: -keyStep, ArrowRight: keyStep }[event.key];
        if (travel === undefined) return;
        event.preventDefault();
        const started = begin(event.currentTarget);
        onResize(widthAfter(started.start, grows * travel, started.range));
      }}
    />
  );
}
