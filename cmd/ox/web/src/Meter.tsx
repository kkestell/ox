import { Gauge } from "lucide-react";
import { type CSSProperties, useCallback, useState } from "react";
import { Button } from "./Button.tsx";
import { useClock } from "./clock.ts";
import type { Layout } from "./layout.ts";
import styles from "./Meter.module.css";
import { Picker } from "./Picker.tsx";
import { harnessLabel } from "./settings.ts";
import { meter, type UsageStatus, usageAge } from "./usage.ts";

const tokenCount = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const tokens = (n: number) => tokenCount.format(n).toLowerCase();

function Bar({ percent, tick }: { percent: number; tick?: number }) {
  return (
    <div className={styles.bar} aria-hidden style={{ "--used": percent, "--tick": tick } as CSSProperties}>
      <span />
      {tick !== undefined && <i />}
    </div>
  );
}

export function Meter({ status, harness, layout }: { status: UsageStatus; harness: string; layout: Layout }) {
  const [at, setAt] = useState<HTMLElement>();
  const close = useCallback(() => setAt(undefined), []);
  const now = useClock(60_000);
  const { context, windows, risks } = meter(status, now);
  const description = [
    context && `${context.percent}% context${context.warning ? ", nearly full" : ""}`,
    ...risks.map((w) => `${w.short} ${w.percent}%`),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={styles.meter}>
      <Button
        aria-label="Context and usage"
        aria-description={description || "Usage only"}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        className={styles.trigger}
        onClick={(event) => setAt(event.currentTarget)}
      >
        <span className={styles.figure} data-warning={context?.warning || undefined}>
          {context ? (
            <>
              <span className={styles.ring} style={{ "--used": context.percent } as CSSProperties} />
              <span data-fit-part="percent">{context.percent}%</span>
            </>
          ) : (
            <Gauge aria-hidden />
          )}
        </span>
        {risks.map((w) => (
          <span className={styles.chip} key={w.short}>
            <Gauge aria-hidden />
            {w.short} {w.percent}%
          </span>
        ))}
      </Button>
      {at && (
        <Picker
          layout={layout}
          label="Context and usage"
          sheetTitle="Session"
          at={{ element: at, align: "end" }}
          onClose={close}
        >
          <div className={styles.details}>
            {context && (
              <section>
                <h3>{layout === "phone" ? "Context" : "Context window"}</h3>
                <strong>{context.percent}%</strong>
                <small className={styles.tokens}>
                  {tokens(context.tokens)} / {tokens(context.window)} tokens
                </small>
                <Bar percent={context.percent} />
              </section>
            )}
            {windows.length > 0 && (
              <section>
                <h3>Usage · {harnessLabel(harness)}</h3>
                {windows.map((w) => (
                  <div key={w.short} className={styles.window}>
                    <div className={styles.row}>
                      <strong>{w.label}</strong>
                      <span>{w.kind === "reset" ? "reset" : `${w.percent}%`}</span>
                    </div>
                    {w.kind === "current" && (
                      <>
                        <Bar percent={w.percent} tick={w.tick} />
                        <small>
                          {w.pace} · {w.reset}
                        </small>
                      </>
                    )}
                  </div>
                ))}
              </section>
            )}
            {windows.length > 0 && (
              <small>│ = even pace{status.usageAt && ` · ${usageAge(status.usageAt, now)}`}</small>
            )}
          </div>
        </Picker>
      )}
    </div>
  );
}
