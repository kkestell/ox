import type { LucideIcon } from "lucide-react";
import styles from "./EmptyState.module.css";

// EmptyState centers an icon over a title, and a description under it, in the
// space it fills.
export function EmptyState({
  icon: Icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
}) {
  return (
    <div className={styles.empty}>
      <Icon aria-hidden className={styles.icon} />
      <h2 className={styles.title}>{title}</h2>
      {description && <p className={styles.description}>{description}</p>}
    </div>
  );
}
