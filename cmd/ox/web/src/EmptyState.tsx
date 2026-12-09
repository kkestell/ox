import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { classNames } from "./classNames.ts";
import styles from "./EmptyState.module.css";

// EmptyState centers an icon over a title, and a description and children
// under it, in the space it fills.
export function EmptyState({
  icon: Icon,
  title,
  description,
  prominent = false,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  prominent?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={classNames(styles.empty, prominent && styles.prominent)}>
      <Icon aria-hidden className={styles.icon} />
      <h2 className={styles.title}>{title}</h2>
      {description && <p className={styles.description}>{description}</p>}
      {children}
    </div>
  );
}
