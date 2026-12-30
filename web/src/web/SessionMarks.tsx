// The marks that tell how a session is going, wherever a row stands for one.

import { CircleSmall, File, GitPullRequest } from "lucide-react";
import { classNames } from "./classNames";
import { phaseLabels } from "./groups";
import type { SessionSummary } from "./session";
import styles from "./SessionMarks.module.css";

/** A session row's lead: a dot colored for its phase, or for a call waiting for approval. */
export function StatusDot({ session }: { session: SessionSummary }) {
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
      <CircleSmall aria-hidden />
    </span>
  );
}

/** The sidebar's lead of a session not yet started, which has no dot. */
export function DraftSpace() {
  return <span role="img" aria-label="Draft" />;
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
