import type { ReactNode } from "react";
import type { Layout } from "./layout.ts";
import styles from "./Picker.module.css";
import { Popover } from "./Popover.tsx";
import { Sheet } from "./Sheet.tsx";

export function Picker({
  layout,
  label,
  sheetTitle = label,
  at,
  onClose,
  children,
}: {
  layout: Layout;
  label: string;
  sheetTitle?: string;
  at: Element;
  onClose: () => void;
  children: ReactNode;
}) {
  return layout === "phone" ? (
    <Sheet title={sheetTitle} onClose={onClose}>
      {children}
    </Sheet>
  ) : (
    <Popover role="dialog" label={label} at={at} onClose={onClose} className={styles.picker}>
      {children}
    </Popover>
  );
}
