import {
  CircleCheck,
  LoaderCircle,
  SquareArrowOutUpRight,
  TriangleAlert,
} from "lucide-react";
import { useId } from "react";
import type { PullRequest } from "../shared/oxd";
import { classNames } from "./classNames";
import { EmptyState } from "./EmptyState";
import styles from "./PullRequests.module.css";
import { pullDetail, pullGroups, type PullTarget, pullTarget } from "./pulls";
import {
  DraftIcon,
  PullRequestIcon,
  StatusDot,
  UnreadMark,
} from "./SessionMarks";
import { store, useStore } from "./store";

const none = { sessions: new Map(), workspaces: [] };

function show(pull: PullRequest, target: PullTarget) {
  switch (target.kind) {
    case "session":
      return store.navigate({ kind: "session", id: target.session.id });
    case "draft":
      return store.navigate({ kind: "draft", id: target.id });
    case "new":
      return store.newPullDraft(pull, target.cwd);
    case "github":
      return undefined;
  }
}

/**
 * A pull request, marked as its session is in the sidebar. A click anywhere
 * but on the button at its end opens what `pullTarget` finds for it.
 */
function Pull({
  pull,
  pulls,
}: {
  pull: PullRequest;
  /** All that are listed. */
  pulls: readonly PullRequest[];
}) {
  const { url, title } = pull;
  const leadId = useId();
  const detailId = useId();
  const { sessions, workspaces } = useStore(({ server }) => server) ?? none;
  const drafts = useStore((state) => state.drafts);
  const target = pullTarget(pull, sessions, drafts, workspaces);
  const session = target.kind === "session" ? target.session : null;
  const unread = session !== null && session.unread !== null;
  const link = { href: url, target: "_blank", rel: "noreferrer" };
  const main = {
    className: classNames(styles.title, unread && styles.unread),
    "aria-describedby": `${leadId} ${detailId}`,
  };
  return (
    <li className={styles.pull}>
      <span id={leadId} className={styles.lead}>
        {session ? (
          <StatusDot session={session} />
        ) : target.kind === "draft" ? (
          <DraftIcon />
        ) : (
          <PullRequestIcon />
        )}
      </span>
      <div className={styles.text}>
        <div className={styles.first}>
          {target.kind === "github" ? (
            <a {...link} {...main}>
              {title}
            </a>
          ) : (
            <button type="button" {...main} onClick={() => show(pull, target)}>
              {title}
            </button>
          )}
          {unread && <UnreadMark />}
        </div>
        <p id={detailId} className={styles.detail}>
          {pullDetail(pull, pulls)}
        </p>
      </div>
      <a
        {...link}
        className={styles.github}
        aria-label={`Open ${title} on GitHub`}
        title="Open on GitHub"
      >
        <SquareArrowOutUpRight aria-hidden />
      </a>
    </li>
  );
}

/** The pull requests that concern the user, by what they ask of them. */
export function PullRequests() {
  const known = useStore((state) => state.server?.pullRequests);
  if (!known) {
    return (
      <p role="status" className={styles.loading}>
        <LoaderCircle aria-label="Loading" className="spin" />
      </p>
    );
  }
  const { pulls, problems } = known;
  if (pulls.length === 0 && problems.length === 0) {
    return (
      <EmptyState
        icon={CircleCheck}
        title="No Pull Requests"
        description="Those that concern the accounts signed in to the GitHub CLI show here."
      />
    );
  }
  return (
    <div className={styles.page}>
      <div className={styles.content}>
        {problems.map((problem) => (
          <p key={problem} role="status" className={styles.problem}>
            <TriangleAlert aria-hidden />
            <span>{problem}</span>
          </p>
        ))}
        {pullGroups(pulls).map(({ group, title, pulls: listed }) => (
          <section key={group} aria-label={title}>
            <h2 className={styles.heading}>{title}</h2>
            <ul className={styles.list}>
              {listed.map((pull) => (
                <Pull
                  key={`${pull.account} ${pull.url}`}
                  pull={pull}
                  pulls={pulls}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
