import type { SessionId } from "./session";
import styles from "./Steers.module.css";
import { useStore } from "./store";

/** No steers, so a selector that reads none returns the same each time. */
const none: readonly string[] = [];

/**
 * The user's steers of the turn running that the agent has not taken,
 * oldest first. Only the watched session's are known.
 */
export function Steers({ session }: { session: SessionId }) {
  const steers = useStore((state) =>
    state.server?.watched?.id === session ? state.server.watched.steers : none,
  );
  if (steers.length === 0) return null;
  return (
    <section className={styles.list} aria-label="Steers waiting">
      <p className={styles.caption}>Waiting for the agent’s next step</p>
      {steers.map((steer, index) => (
        <p key={index} className={styles.steer}>
          {steer}
        </p>
      ))}
    </section>
  );
}
