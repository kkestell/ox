import type { LucideIcon } from "lucide-react";
import { useId } from "react";
import styles from "./SegmentedControl.module.css";

type Option<T extends string> = { value: T; label: string; icon: LucideIcon };

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div className={styles.track} role="radiogroup" aria-label={label}>
      {options.map(({ value: option, label: title, icon: Icon }) => (
        <label key={option} title={title} className={styles.segment}>
          <input
            type="radio"
            name={name}
            aria-label={title}
            value={option}
            checked={value === option}
            onChange={() => onChange(option)}
          />
          <Icon aria-hidden />
        </label>
      ))}
    </div>
  );
}
