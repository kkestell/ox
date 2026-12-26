import { useLayoutEffect, useRef, useState } from "react";
import { widthAfter, widthRange } from "./geometry";
import { Separator } from "./Separator";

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
 * A splitter between a column and the detail beside it. It resizes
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
    <Separator
      ref={ref}
      label={label}
      controls={controls}
      axis="x"
      value={value}
      onStart={() => {
        if (!ref.current) throw new Error("The splitter is not in the page");
        const { column, detail } = panes(ref.current, side);
        const own = span(column);
        const range = widthRange(own, span(detail));
        return (travel) =>
          onResize(widthAfter(own.width, grows * travel, range));
      }}
    />
  );
}
