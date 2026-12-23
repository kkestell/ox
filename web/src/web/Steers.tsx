import { Info } from "lucide-react";
import type { SessionId } from "./session";
import { SentImages } from "./Images";
import styles from "./Steers.module.css";
import { useStore } from "./store";
import type { Message } from "../shared/urd";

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
      {steers.map(({ from, text, images }, index) =>
        from === "User" || (from !== "Ur" && "Session" in from) ? (
          <div key={index} className={styles.steer}>
            <SentImages images={images} />
            {text.trim() !== "" && (
              <p className={styles.bubble}>
                {from === "User" ? text : `From ${from.Session}: ${text}`}
              </p>
            )}
          </div>
        ) : (
          <p key={index} className={styles.notice}>
            <Info role="img" aria-label="Notice from Ur" />
            <span>
              {from === "Ur"
                ? text
                : `shell ended: ${from.Command.description}`}
            </span>
          </p>
        ),
      )}
    </section>
  );
}
