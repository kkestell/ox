import { ChevronDown, ChevronRight } from "lucide-react";
import type { CSSProperties } from "react";
import styles from "./Row.module.css";

// Row is a selectable row, indented by depth and set a size smaller below the
// top level, with an optional chevron after its title that opens and closes
// the rows beneath it.
export function Row({
  title,
  selected,
  depth = 0,
  disclosure,
  onClick,
}: {
  title: string;
  selected: boolean;
  depth?: number;
  disclosure?: { open: boolean; label: string; onToggle: () => void };
  onClick: () => void;
}) {
  const Chevron = disclosure?.open ? ChevronDown : ChevronRight;
  return (
    <div
      className={[styles.row, depth > 0 && styles.nested, selected && styles.selected].filter(Boolean).join(" ")}
      style={{ "--depth": depth } as CSSProperties}
    >
      <button className={styles.select} type="button" aria-current={selected ? "page" : undefined} onClick={onClick}>
        {title}
      </button>
      {disclosure && (
        <button
          className={styles.disclosure}
          type="button"
          aria-label={disclosure.label}
          title={disclosure.label}
          aria-expanded={disclosure.open}
          onClick={disclosure.onToggle}
        >
          <Chevron aria-hidden />
        </button>
      )}
    </div>
  );
}
