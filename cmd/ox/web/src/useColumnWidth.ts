import { type KeyboardEvent, type PointerEvent, type RefObject, useCallback, useRef, useState } from "react";
import { type Edge, keyStep, type Range, type Span, widthAfter, widthRange } from "./columns.ts";
import type { ResizeHandleProps } from "./ResizeHandle.tsx";

// measure reads an element's rendered width and the bounds its CSS gives it.
function measure(element: HTMLElement): Span {
  const style = getComputedStyle(element);
  const px = (value: string) => (value === "none" ? Infinity : Number.parseFloat(value));
  return { width: Math.round(element.getBoundingClientRect().width), min: px(style.minWidth), max: px(style.maxWidth) };
}

// useColumnWidth makes a column resizable by a handle on its edge, keeping a
// width for each key, such as each session's. ref goes on the column, width
// on its style once measured, and handle on its ResizeHandle, which exists
// once the column has been measured under the key. detail is the element
// that gives up or takes the width the column gains or loses.
export function useColumnWidth(edge: Edge, detail: RefObject<HTMLElement | null>, key = "") {
  const column = useRef<HTMLElement | null>(null);
  const [spans, setSpans] = useState<ReadonlyMap<string, Span>>(new Map());
  const span = spans.get(key);
  const setSpan = useCallback(
    (change: (span: Span | undefined) => Span | undefined) =>
      setSpans((spans) => {
        const next = change(spans.get(key));
        return next === undefined || next === spans.get(key) ? spans : new Map(spans).set(key, next);
      }),
    [key],
  );
  const drag = useRef<{ from: number; start: number; range: Range }>(undefined);

  // A new key gives a new ref, so React detaches and reattaches it and the
  // column is measured under that key.
  const ref = useCallback(
    (element: HTMLElement | null) => {
      column.current = element;
      if (element) setSpan((span) => span ?? measure(element));
    },
    [setSpan],
  );

  // begin measures the column and the detail for a resize starting now.
  const begin = () => {
    const now = measure(column.current!);
    return { start: now.width, range: widthRange(now, measure(detail.current!)) };
  };
  const resize = (width: number) => setSpan((span) => span && { ...span, width });

  const handle: ResizeHandleProps | undefined = span && {
    value: span.width,
    min: span.min,
    max: span.max,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { from: event.clientX, ...begin() };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (d) resize(widthAfter(d.start, event.clientX - d.from, edge, d.range));
    },
    onLostPointerCapture() {
      drag.current = undefined;
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      const travel = { ArrowLeft: -keyStep, ArrowRight: keyStep }[event.key];
      if (travel === undefined) return;
      event.preventDefault();
      const { start, range } = begin();
      resize(widthAfter(start, travel, edge, range));
    },
  };

  return { ref, width: span?.width, handle };
}
