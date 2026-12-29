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
  look = "plain",
  changed = false,
  lead,
  toggle,
  trail,
  onClick,
  menu,
}: {
  title: string;
  selected: boolean;
  /** How the title stands among the others: bold for one unread, dim for one that needs nothing. */
  look?: "unread" | "plain" | "dim";
  /** Whether it has uncommitted changes, which put the title in italics. */
  changed?: boolean;
  /** A small icon. It describes the row. */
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
  const noteId = useId();
  /** What the title's look says. */
  const note = [look === "unread" && "Unread", changed && "Uncommitted changes"]
    .filter(Boolean)
    .join(", ");
  const described = [lead && leadId, note && noteId, trail && trailId].filter(
    Boolean,
  );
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
          title={note || undefined}
          className={classNames(
            styles.title,
            styles[look],
            changed && styles.changed,
          )}
        >
          {title}
        </span>
        <span id={noteId} hidden>
          {note}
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
