import { Info } from "lucide-react";
import type { SessionId } from "./session";
import { SentImages } from "./Images";
import styles from "./Steers.module.css";
import { useWaiting } from "./store";

/** The messages that the agent takes as soon as it can. */
export function Steers({ session }: { session: SessionId }) {
  const steers = useWaiting(session).filter(({ queued }) => !queued);
  if (steers.length === 0) return null;
  return (
    <section className={styles.list} aria-label="Steers waiting">
      {steers.map(({ message: { from, text, images } }, index) =>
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
