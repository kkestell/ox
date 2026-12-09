import { Button } from "./Button.tsx";
import styles from "./ConnectionNotice.module.css";
import type { Link } from "./connection.ts";

// ConnectionNotice tells the user the link to oxd is down: retrying, or given
// up with a Reload button. It renders nothing otherwise.
export function ConnectionNotice({ link }: { link: Link }) {
  switch (link) {
    case "reconnecting":
      return (
        <p role="status" className={styles.notice}>
          Reconnecting to oxd…
        </p>
      );
    case "lost":
      return (
        <div role="alert" className={`${styles.notice} ${styles.lost}`}>
          <p className={styles.message}>Lost connection to oxd</p>
          <Button onClick={() => location.reload()}>Reload</Button>
        </div>
      );
    default:
      return null;
  }
}
