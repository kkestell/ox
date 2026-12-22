import { Info } from "lucide-react";
import type { SessionId } from "./session";
import styles from "./Steers.module.css";
import { useStore } from "./store";
import type { Message } from "./urd";

/** No steers, so a selector that reads none returns the same each time. */
const none: readonly Message[] = [];

/**
 * The messages that the agent has not taken, oldest first. Only the watched
 * session's are known.
 */
export function Steers({ session }: { session: SessionId }) {
  const steers = useStore((state) =>
    state.server?.watched?.id === session ? state.server.watched.steers : none,
  );
  if (steers.length === 0) return null;
  return (
    <section className={styles.list} aria-label="Steers waiting">
      <p className={styles.caption}>Waiting for the agent’s next step</p>
      {steers.map(({ from, text }, index) =>
        from === "Ur" ? (
          <p key={index} className={styles.notice}>
            <Info role="img" aria-label="Notice from Ur" />
            <span>{text}</span>
          </p>
        ) : (
          <p key={index} className={styles.steer}>
            {from === "User" ? text : `From ${from.Session}: ${text}`}
          </p>
        ),
      )}
    </section>
  );
}
