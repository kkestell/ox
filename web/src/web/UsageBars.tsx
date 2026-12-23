import { useEffect, useState } from "react";
import type { UsageLimit } from "../shared/urd";
import { limitAt, limitName, type Pace } from "./usage";
import styles from "./UsageBars.module.css";

const paces: Record<Pace, string> = {
  "very-under": "Far behind pace",
  under: "Behind pace",
  even: "On pace",
  over: "Ahead of pace",
  "very-over": "Far ahead of pace",
};

const percent = (value: number) => `${value}%`;

/** A subscription's limits: how much of each is used, and when it resets. */
export function UsageBars({ limits }: { limits: readonly UsageLimit[] }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <ul aria-label="Subscription usage" className={styles.usage}>
      {limits.map((limit) => (
        <Limit key={limit.seconds} limit={limit} now={now} />
      ))}
    </ul>
  );
}

function Limit({ limit, now }: { limit: UsageLimit; now: number }) {
  const name = limitName(limit);
  const current = limitAt(limit, now);
  if (current === null) return <li>{name} reset</li>;
  const { elapsed, pace, left } = current;
  return (
    <li data-pace={pace} title={`${paces[pace]}. Resets in ${left}.`}>
      {name}
      <span aria-hidden className={styles.bar}>
        <span
          className={styles.used}
          style={{ width: percent(Math.min(limit.used, 100)) }}
        />
        <span className={styles.elapsed} style={{ left: percent(elapsed) }} />
      </span>
      <span className={styles.percent}>{percent(limit.used)}</span>
      <span>{left}</span>
    </li>
  );
}
