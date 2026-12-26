import { type ReactNode, type RefObject, useId } from "react";
import { classNames } from "./classNames";
import { type MenuHandle, menuTrigger } from "./Menu";
import styles from "./Row.module.css";

/**
 * A selectable row: an optional lead in a fixed slot, then a one-line title
 * that fades over its end when cut short, then an optional button of its own
 * and trail. A click anywhere but on that button selects the row, and a
 * right-click opens `menu`.
 */
export function Row({
  title,
  selected,
  strong = false,
  lead,
  toggle,
  trail,
  onClick,
  menu,
}: {
  title: string;
  selected: boolean;
  /** Whether the title stands out. */
  strong?: boolean;
  /** A status dot or small icon. It describes the row. */
  lead?: ReactNode;
  /** A button after the title, which keeps its clicks. */
  toggle?: ReactNode;
  /** Small marks at the row's end, which describe it too. */
  trail?: ReactNode;
  onClick: () => void;
  menu?: RefObject<MenuHandle | null>;
}) {
  const titleId = useId();
  const leadId = useId();
  const trailId = useId();
  const described = [lead && leadId, trail && trailId].filter(Boolean);
  return (
    // The button's click, by key or pointer, reaches the row as any other does.
    <div
      role="presentation"
      className={styles.row}
      onClick={onClick}
      {...(menu && menuTrigger(menu))}
    >
      {lead && (
        <span id={leadId} className={styles.lead}>
          {lead}
        </span>
      )}
      <button
        type="button"
        className={styles.main}
        aria-current={selected ? "page" : undefined}
        aria-labelledby={titleId}
        aria-describedby={
          described.length > 0 ? described.join(" ") : undefined
        }
      >
        <span
          id={titleId}
          className={classNames(styles.title, strong && styles.strong)}
        >
          {title}
        </span>
      </button>
      {toggle}
      {trail && (
        <span id={trailId} className={styles.trail}>
          {trail}
        </span>
      )}
    </div>
  );
}
