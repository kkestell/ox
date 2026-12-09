import type { CSSProperties } from "react";
import { useMinuteClock } from "./clock.ts";
import styles from "./StatusLine.module.css";
import { contextFraction, contextSummary, reading, type UsageStatus, windowName } from "./usage.ts";

export function StatusLine({ status }: { status: UsageStatus }) {
  const now = useMinuteClock();
  return (
    // biome-ignore lint/a11y/useSemanticElements: status readings are not form controls.
    <div className={styles.status} aria-label="Session Status" role="group">
      {status.usage.map((window) => {
        const value = reading(window, now);
        return (
          <span key={window.interval_seconds} className={styles.window}>
            {windowName(window)}{" "}
            {value.kind === "reset" ? (
              "reset"
            ) : (
              <>
                <span className={value.pace && styles[value.pace]}>{value.percent}%</span>{" "}
                <span className={styles.remaining}>{value.left}</span>
              </>
            )}
          </span>
        );
      })}
      {status.context && (
        <span
          role="img"
          aria-label={contextSummary(status.context)}
          title={contextSummary(status.context)}
          className={styles.ring}
          style={{ "--fraction": contextFraction(status.context) } as CSSProperties}
        />
      )}
    </div>
  );
}
