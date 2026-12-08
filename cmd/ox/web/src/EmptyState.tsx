import type { LucideIcon } from "lucide-react";
import styles from "./EmptyState.module.css";

// EmptyState centers an icon over a title in the space it fills.
export function EmptyState({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  return (
    <div className={styles.empty}>
      <Icon aria-hidden className={styles.icon} />
      <h2 className={styles.title}>{title}</h2>
    </div>
  );
}
