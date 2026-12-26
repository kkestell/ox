import { useEffect, useId, useState } from "react";
import type { UsageLimit } from "../shared/oxd";
import { classNames } from "./classNames";
import { keepFocus } from "./keyboard";
import popover from "./Popover.module.css";
import { limitAt, limitName, type Pace, shortest } from "./usage";
import styles from "./UsageBars.module.css";

const paces: Record<Pace, string> = {
  "very-under": "Far behind pace",
  under: "Behind pace",
  even: "On pace",
  over: "Ahead of pace",
  "very-over": "Far ahead of pace",
};

const percent = (value: number) => `${value}%`;

/**
 * A subscription's limits: how much of each is used, and when it resets. A
 * phone or a narrow pane has room for how much of the shortest is used, which
 * opens the rest.
 */
export function UsageBars({ limits }: { limits: readonly UsageLimit[] }) {
  const id = useId();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const first = shortest(limits);
  if (first === undefined) return null;
  const all = limits.map((limit) => (
    <li key={limit.seconds}>
      <Limit limit={limit} now={now} />
    </li>
  ));
  return (
    <>
      <ul aria-label="Subscription usage" className={styles.usage}>
        {all}
      </ul>
      <button
        type="button"
        className={styles.shortest}
        popoverTarget={id}
        onMouseDown={keepFocus}
      >
        <Limit limit={first} now={now} />
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Subscription usage"
        data-anchor="start"
        className={classNames(popover.popover, styles.popover)}
        onMouseDown={keepFocus}
      >
        <ul className={styles.stack}>{all}</ul>
      </div>
    </>
  );
}

function Limit({ limit, now }: { limit: UsageLimit; now: number }) {
  const name = limitName(limit);
  const current = limitAt(limit, now);
  if (current === null) return <span>{name} reset</span>;
  const { elapsed, pace, left } = current;
  return (
    <span
      className={styles.limit}
      data-pace={pace}
      title={`${paces[pace]}. Resets in ${left}.`}
    >
      <span>{name}</span>
      <span aria-hidden className={styles.bar}>
        <span
          className={styles.used}
          style={{ width: percent(Math.min(limit.used, 100)) }}
        />
        <span className={styles.elapsed} style={{ left: percent(elapsed) }} />
      </span>
      <span className={styles.percent}>{percent(limit.used)}</span>
      <span className={styles.left}>{left}</span>
    </span>
  );
}
