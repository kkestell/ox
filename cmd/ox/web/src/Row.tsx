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

// Tree is a row's place in a tree: guides has one entry per level above the
// row, saying whether that level's guide runs on below it, and stem is set
// when the row's children follow it.
export type Tree = { guides: readonly boolean[]; stem: boolean };

// Guides draws a tree row's guides, centered on the lead slots: a line down
// each open level above the row, an elbow from its parent's line to its own
// lead, and a stem from its lead toward its children.
function Guides({ tree: { guides, stem } }: { tree: Tree }) {
  const depth = guides.length;
  const at = (level: number) => ({ "--level": level }) as CSSProperties;
  return (
    <span aria-hidden className={styles.guides}>
      {guides
        .flatMap((runs, level) => (runs ? [level] : []))
        .map((level) => (
          <span key={level} className={styles.guide} style={at(level)} />
        ))}
      {depth > 0 && (
        <span
          className={classNames(styles.guide, styles.elbow, !guides[depth - 1] && styles.last)}
          style={at(depth - 1)}
        />
      )}
      {stem && <span className={classNames(styles.guide, styles.stem)} style={at(depth)} />}
    </span>
  );
}

// Row is a selectable row, indented by depth and set a size smaller below the
// top level. An optional lead sits in a fixed slot before its title, and a
// tree row draws guides between the leads of parents and children. Its title
// is one line that fades over its end when cut short, with an optional chevron
// after it that opens and closes the rows beneath it, and an optional mark at
// the row's trailing edge.
export function Row({
  title,
  selected,
  depth = 0,
  bold,
  shimmer,
  disclosure,
  expanded,
  icon,
  lead,
  tree,
  description,
  titleClassName,
  titleTooltip,
  mark,
  onClick,
  onMenu,
}: {
  title: string;
  selected: boolean;
  depth?: number;
  bold?: boolean;
  shimmer?: boolean;
  icon?: ReactNode;
  // lead and mark describe the select button.
  lead?: ReactNode;
  tree?: Tree;
  description?: string;
  titleClassName?: string;
  titleTooltip?: string;
  expanded?: boolean;
  disclosure?: { open: boolean; label: string; onToggle: () => void };
  mark?: ReactNode;
  onClick: () => void;
  onMenu?: (at: Point) => void;
}) {
  const trigger = useMenuTrigger(onMenu);
  const leadId = useId();
  const markId = useId();
  const Chevron = (expanded ?? disclosure?.open) ? ChevronDown : ChevronRight;
  const describedBy = [lead && leadId, mark && markId].filter(Boolean).join(" ");
  return (
    <div
      {...trigger}
      className={classNames(
        styles.row,
        depth > 0 && styles.nested,
        selected && (tree ? styles.treeSelected : styles.selected),
      )}
      style={{ "--depth": depth } as CSSProperties}
    >
      {tree && <Guides tree={tree} />}
      {lead && (
        <span id={leadId} className={styles.lead}>
          {lead}
        </span>
      )}
      <button
        className={styles.select}
        type="button"
        title={titleTooltip}
        aria-description={description}
        aria-expanded={expanded}
        aria-current={selected ? "page" : undefined}
        aria-describedby={describedBy || undefined}
        onClick={onClick}
      >
        {icon && (
          <span aria-hidden className={styles.icon}>
            {icon}
          </span>
        )}
        <span className={classNames(styles.title, titleClassName, bold && styles.bold)}>
          <span className={shimmer ? styles.shimmer : undefined} onAnimationStart={shimmer ? alignShimmer : undefined}>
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
