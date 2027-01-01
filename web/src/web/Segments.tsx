import type { LucideIcon } from "lucide-react";
import { classNames } from "./classNames";
import styles from "./Segments.module.css";

type Segment<T extends string> = {
  value: T;
  label: string;
  /** Shown in place of the label, which then names it. */
  icon?: LucideIcon;
};

/** A choice of one of a few views, which it switches between at once. */
export function Segments<T extends string>({
  label,
  segments,
  value,
  onChange,
  className,
}: {
  label: string;
  segments: readonly Segment<T>[];
  /** Null while none of them shows. */
  value: T | null;
  onChange: (value: T) => void;
  className?: string | undefined;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={classNames(styles.segments, className)}
    >
      {segments.map(({ value: each, label, icon: Icon }) => (
        <button
          key={each}
          type="button"
          aria-pressed={each === value}
          {...(Icon && { "aria-label": label, title: label })}
          onClick={() => onChange(each)}
        >
          {Icon ? <Icon aria-hidden /> : label}
        </button>
      ))}
    </div>
  );
}
