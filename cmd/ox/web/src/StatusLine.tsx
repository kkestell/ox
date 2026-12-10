import { useClock } from "./clock.ts";
import type { UsageWindow } from "./protocol.ts";
import styles from "./StatusLine.module.css";
import { reading, windowName } from "./usage.ts";

// StatusLine shows each subscription window's usage and the time until it resets.
export function StatusLine({ usage }: { usage: readonly UsageWindow[] }) {
  const now = useClock(60_000);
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
                <span className={value.pace && styles[value.pace]}>{value.percent}%</span>
                <span className={styles.remaining} data-fit-part="reset">
                  {value.left}
                </span>
              </>
            )}
          </span>
        );
      })}
    </div>
  );
}
