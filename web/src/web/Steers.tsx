import type { SessionId } from "./session";
import { SentImages } from "./Images";
import styles from "./Steers.module.css";
import { useWaiting } from "./store";
import { isNotification } from "./translate";

/** Messages from the user and other sessions waiting to steer the turn. */
export function Steers({ session }: { session: SessionId }) {
  const steers = useWaiting(session).flatMap(({ id, queued, message }) => {
    const { from, text, images } = message;
    if (queued || isNotification(from)) return [];
    return [
      <div key={id} className={styles.steer}>
        <SentImages images={images} />
        {text.trim() !== "" && (
          <p className={styles.bubble}>
            {from === "User" ? text : `From ${from.Session}: ${text}`}
          </p>
        )}
      </div>,
    ];
  });
  if (steers.length === 0) return null;
  return (
    <section className={styles.list} aria-label="Steers waiting">
      {steers}
    </section>
  );
}
