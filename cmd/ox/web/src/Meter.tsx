import { Gauge } from "lucide-react";
import { type CSSProperties, useCallback, useState } from "react";
import { Button } from "./Button.tsx";
import { useClock } from "./clock.ts";
import type { Layout } from "./layout.ts";
import styles from "./Meter.module.css";
import { Picker } from "./Picker.tsx";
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

function UsageBars({ windows }: { windows: ReturnType<typeof meter>["windows"] }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: the windows are a labeled group of meters, not a fieldset.
    <div className={styles.usage} role="group" aria-label="Usage">
      {windows.map((w) =>
        w.kind === "reset" ? (
          <span key={w.short} className={styles.inline}>
            {w.short} reset
          </span>
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: the reading holds a pace tick and text, and a <meter> renders no children.
          <div
            key={w.short}
            className={styles.inline}
            role="meter"
            aria-label={`${w.label} usage`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={w.percent}
            aria-valuetext={`${w.percent}%, ${w.pace}, ${w.reset}`}
            data-risk={w.risk || undefined}
          >
            {w.short}
            <Bar percent={w.percent} tick={w.tick} />
            <span className={styles.percent}>{w.percent}%</span>
            <span className={styles.until}>{w.until}</span>
          </div>
        ),
      )}
    </div>
  );
}

export function Meter({ status, layout }: { status: UsageStatus; layout: Layout }) {
  const [at, setAt] = useState<HTMLElement>();
  const close = useCallback(() => setAt(undefined), []);
  const now = useClock(60_000);
  const { context, windows, risks: allRisks } = meter(status, now);
  const risks = layout === "phone" ? allRisks : [];
  const description = [
    context && `${context.percent}% context${context.warning ? ", nearly full" : ""}`,
    ...risks.map((w) => `${w.short} ${w.percent}%`),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {layout === "desktop" && windows.length > 0 && <UsageBars windows={windows} />}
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
            {context ? `${context.percent}%` : <Gauge aria-hidden />}
          </span>
          {risks.map((w) => (
            <span className={styles.chip} key={w.short}>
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
                  <h3>Usage</h3>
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
              {windows.length > 0 && status.usageAt && <small>{usageAge(status.usageAt, now)}</small>}
            </div>
          </Picker>
        )}
      </div>
    </>
  );
}
