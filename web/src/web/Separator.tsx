import { type RefObject, useRef } from "react";
import { keyStep } from "./geometry";
import styles from "./Separator.module.css";
import type { Axis } from "./tabs";

/**
 * The focusable line between two panes, which moves along `axis` by drag or
 * arrow keys.
 */
export function Separator({
  ref,
  label,
  controls,
  axis,
  value,
  onStart,
}: {
  ref?: RefObject<HTMLDivElement | null>;
  label: string;
  /** The id of what it resizes. */
  controls?: string;
  axis: Axis;
  value: { now: number; min: number; max: number };
  /**
   * Called as a move begins. What it returns resizes the panes to how far, in
   * pixels, the line has moved since.
   */
  onStart: () => (travel: number) => void;
}) {
  const drag = useRef<{ from: number; move: (travel: number) => void }>(null);
  const x = axis === "x";
  const point = x ? "clientX" : "clientY";
  return (
    // A window splitter is a focusable separator, which <hr> is not.
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-orientation={x ? "vertical" : "horizontal"}
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={value.now}
      aria-valuemin={value.min}
      aria-valuemax={value.max}
      className={styles.separator}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // Preventing the default keeps text from selecting, and focus with it.
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { from: event[point], move: onStart() };
      }}
      onPointerMove={(event) => {
        const { current } = drag;
        current?.move(event[point] - current.from);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const [back, forth] = x
          ? ["ArrowLeft", "ArrowRight"]
          : ["ArrowUp", "ArrowDown"];
        if (event.key !== back && event.key !== forth) return;
        event.preventDefault();
        onStart()(event.key === back ? -keyStep : keyStep);
      }}
    />
  );
}
