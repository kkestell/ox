import styles from "./FileHeading.module.css";
import type { PreviewHeading } from "./files.ts";

export function FileHeading({ title, subtitle }: PreviewHeading) {
  return (
    <div className={styles.heading}>
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  );
}
