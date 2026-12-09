import { ChevronDown, ChevronRight } from "lucide-react";
import { type AnimationEvent, type CSSProperties, type ReactNode, useId } from "react";
import { classNames } from "./classNames.ts";
import { type Point, useMenuTrigger } from "./menu.ts";
import styles from "./Row.module.css";

// alignShimmer starts a shimmer at the document timeline's origin, so every
// shimmering title sweeps in step whenever its animation starts.
function alignShimmer(event: AnimationEvent<HTMLElement>) {
  for (const animation of event.currentTarget.getAnimations()) animation.startTime = 0;
}

// Row is a selectable row, indented by depth and set a size smaller below the
// top level. Its title is one line that fades over its end when cut short,
// with an optional chevron after it that opens and closes the rows beneath it,
// and an optional mark at the row's trailing edge.
export function Row({
  title,
  selected,
  depth = 0,
  emphasis,
  disclosure,
  expanded,
  icon,
  description,
  titleClassName,
  mark,
  onClick,
  onMenu,
}: {
  title: string;
  selected: boolean;
  depth?: number;
  // emphasis bolds the title, or bolds it and sweeps a shimmer across it.
  emphasis?: "bold" | "shimmer";
  icon?: ReactNode;
  description?: string;
  titleClassName?: string;
  expanded?: boolean;
  disclosure?: { open: boolean; label: string; onToggle: () => void };
  // mark sits at the row's trailing edge and describes the select button.
  mark?: ReactNode;
  onClick: () => void;
  onMenu?: (at: Point) => void;
}) {
  const trigger = useMenuTrigger(onMenu);
  const markId = useId();
  const Chevron = (expanded ?? disclosure?.open) ? ChevronDown : ChevronRight;
  return (
    <div
      {...trigger}
      className={classNames(styles.row, depth > 0 && styles.nested, selected && styles.selected)}
      style={{ "--depth": depth } as CSSProperties}
    >
      <button
        className={styles.select}
        type="button"
        aria-description={description}
        aria-expanded={expanded}
        aria-current={selected ? "page" : undefined}
        aria-describedby={mark ? markId : undefined}
        onClick={onClick}
      >
        {icon && (
          <span aria-hidden className={styles.icon}>
            {icon}
          </span>
        )}
        <span className={classNames(styles.title, titleClassName, emphasis && styles.bold)}>
          <span
            className={emphasis === "shimmer" ? styles.shimmer : undefined}
            onAnimationStart={emphasis === "shimmer" ? alignShimmer : undefined}
          >
            {title}
          </span>
        </span>
        {expanded !== undefined && <Chevron aria-hidden className={styles.inlineChevron} />}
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
      {mark && (
        <span id={markId} className={styles.mark}>
          {mark}
        </span>
      )}
    </div>
  );
}
