import type { CSSProperties } from "react";
import { useMinuteClock } from "./clock.ts";
import type { ContextUsage, UsageWindow } from "./protocol.ts";
import styles from "./StatusLine.module.css";
import { contextFraction, contextSummary, reading, windowName } from "./usage.ts";

// ContextRing fills as the session's context window fills.
export function ContextRing({ context }: { context: ContextUsage }) {
  return (
    <span
      role="img"
      aria-label={contextSummary(context)}
      title={contextSummary(context)}
      className={styles.ring}
      style={{ "--fraction": contextFraction(context) } as CSSProperties}
    />
  );
}

// StatusLine shows each subscription window's usage and the time until it resets.
export function StatusLine({ usage }: { usage: readonly UsageWindow[] }) {
  const now = useMinuteClock();
  return (
    // biome-ignore lint/a11y/useSemanticElements: status readings are not form controls.
    <div className={styles.status} aria-label="Session Status" role="group">
      {usage.map((window) => {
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
    </div>
  );
}
