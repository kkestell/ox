import type { ReactNode } from "react";
import type { Layout } from "./layout.ts";
import styles from "./Picker.module.css";
import { type ElementAnchor, Popover } from "./Popover.tsx";
import { Sheet } from "./Sheet.tsx";

export function Picker({
  layout,
  label,
  sheetTitle = label,
  initialFocus,
  at,
  onClose,
  children,
}: {
  layout: Layout;
  label: string;
  sheetTitle?: string;
  initialFocus?: string;
  at: ElementAnchor;
  onClose: () => void;
  children: ReactNode;
}) {
  return layout === "phone" ? (
    <Sheet title={sheetTitle} initialFocus={initialFocus} onClose={onClose}>
      {children}
    </Sheet>
  ) : (
    <Popover
      role="dialog"
      label={label}
      at={at}
      initialFocus={initialFocus}
      onClose={onClose}
      className={styles.picker}
    >
      {children}
    </Popover>
  );
}
