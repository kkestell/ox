import styles from "./Connecting.module.css";
import { classNames } from "./classNames.ts";
import { Spinner } from "./Spinner.ts";

// Connecting tells the user the link to oxd is down and the page is
// reconnecting. className places it.
export function Connecting({ className }: { className?: string }) {
  return (
    <p role="status" className={classNames(className, styles.connecting)}>
      <Spinner className={classNames("spin", styles.spinner)} aria-hidden />
      Connecting…
    </p>
  );
}
