// The marks that tell how a session is going, wherever a row stands for one.

import { CircleAlert, CircleSmall, File, GitPullRequest } from "lucide-react";
import { classNames } from "./classNames";
import { phaseLabels } from "./groups";
import type { SessionSummary } from "./session";
import styles from "./SessionMarks.module.css";

/** A session row's lead: a dot colored for its phase, or an alert for a call waiting for approval. */
export function StatusDot({ session }: { session: SessionSummary }) {
  const Icon = session.asking ? CircleAlert : CircleSmall;
  return (
    <span
      role="img"
      aria-label={
        session.asking ? "Waiting for approval" : phaseLabels[session.phase]
      }
      className={classNames(
        styles.dot,
        session.asking ? styles.asking : styles[session.phase],
      )}
    >
      <Icon aria-hidden />
    </span>
  );
}

/** The lead of a session not yet started. */
export function DraftIcon() {
  return (
    <span role="img" aria-label="Draft" className={styles.icon}>
      <File aria-hidden />
    </span>
  );
}

/** The lead of a pull request without a session. */
export function PullRequestIcon() {
  return (
    <span className={styles.icon}>
      <GitPullRequest aria-hidden />
    </span>
  );
}

/** Marks a session whose last turn the user has yet to see the end of. */
export function UnreadMark() {
  return <span role="img" aria-label="Unread" className={styles.unread} />;
}
