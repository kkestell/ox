import type { KeyboardEvent, PointerEvent } from "react";
import styles from "./ResizeHandle.module.css";

// ResizeHandleProps is a handle's value, the column's width, its bounds in
// CSS pixels, and the handlers that resize the column.
export type ResizeHandleProps = {
  value: number;
  min: number;
  max: number;
  onPointerDown(event: PointerEvent<HTMLElement>): void;
  onPointerMove(event: PointerEvent<HTMLElement>): void;
  onLostPointerCapture(): void;
  onKeyDown(event: KeyboardEvent<HTMLElement>): void;
};

// ResizeHandle is a WAI-ARIA window splitter on a column's edge.
export function ResizeHandle({ label, value, min, max, ...handlers }: ResizeHandleProps & { label: string }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a window splitter is a focusable separator, which <hr> is not.
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      className={styles.handle}
      {...handlers}
    />
  );
}
