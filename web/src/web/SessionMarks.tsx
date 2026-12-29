// The marks that tell how a session is going, wherever a row stands for one.

import {
  File,
  GitPullRequest,
  Hand,
  LoaderCircle,
  MessageSquare,
  Moon,
} from "lucide-react";
import { classNames } from "./classNames";
import { phaseLabels } from "./groups";
import type { SessionPhase, SessionSummary } from "./session";
import styles from "./SessionMarks.module.css";

const phaseIcons = {
  opening: LoaderCircle,
  running: LoaderCircle,
  closing: LoaderCircle,
  ready: MessageSquare,
  stored: Moon,
} satisfies Record<SessionPhase, unknown>;

/** A session row's lead: an icon for its phase, or a hand for a call waiting for approval. */
export function StatusIcon({ session }: { session: SessionSummary }) {
  const Icon = session.asking ? Hand : phaseIcons[session.phase];
  return (
    <span
      role="img"
      aria-label={
        session.asking ? "Waiting for approval" : phaseLabels[session.phase]
      }
      className={classNames(
        styles.icon,
        session.asking ? styles.asking : styles[session.phase],
      )}
    >
      <Icon
        aria-hidden
        className={Icon === LoaderCircle ? "spin" : undefined}
      />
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
