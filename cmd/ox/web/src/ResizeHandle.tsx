import type { KeyboardEvent, PointerEvent } from "react";
import styles from "./ResizeHandle.module.css";

export type ResizeHandleProps = {
  orientation?: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  onPointerDown(event: PointerEvent<HTMLElement>): void;
  onPointerMove(event: PointerEvent<HTMLElement>): void;
  onLostPointerCapture(): void;
  onKeyDown(event: KeyboardEvent<HTMLElement>): void;
};

export function ResizeHandle({
  label,
  value,
  min,
  max,
  orientation = "vertical",
  ...handlers
}: ResizeHandleProps & { label: string }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a window splitter is a focusable separator, which <hr> is not.
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      className={styles.handle}
      {...handlers}
    />
  );
}
