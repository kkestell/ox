import { CircleCheck, GitPullRequest, TriangleAlert } from "lucide-react";
import type { PullRequest } from "../shared/oxd";
import { EmptyState } from "./EmptyState";
import styles from "./PullRequests.module.css";
import { pullGroups, pullName } from "./pulls";
import { store, useStore } from "./store";

/**
 * A pull request. Its title opens the session whose agent opened it, or GitHub
 * if there is none.
 */
function Pull({
  pull,
  showsAccount,
}: {
  pull: PullRequest;
  /** Whether to tell which of the user's accounts it concerns. */
  showsAccount: boolean;
}) {
  const { url, title, author, account, reason } = pull;
  const session = useStore(({ server }) => {
    const id = String(pull.session);
    return server?.sessions.has(id) ? id : null;
  });
  return (
    <li className={styles.pull}>
      {session === null ? (
        <a href={url} target="_blank" rel="noreferrer" className={styles.title}>
          {title}
        </a>
      ) : (
        <button
          type="button"
          title="Open Session"
          className={styles.title}
          onClick={() => store.navigate({ kind: "session", id: session })}
        >
          {title}
        </button>
      )}
      <p className={styles.about}>
        <a href={url} target="_blank" rel="noreferrer">
          {pullName(url)}
        </a>
        {author !== account && ` by ${author}`}
        {showsAccount && ` · ${account}`}
        {` · ${reason}`}
      </p>
    </li>
  );
}

/** The pull requests that concern the user, by what they ask of them. */
export function PullRequests() {
  const known = useStore((state) => state.server?.pullRequests);
  if (!known) {
    return (
      <EmptyState
        icon={GitPullRequest}
        title="Checking GitHub…"
        description="Ox reads your pull requests with the GitHub CLI."
      />
    );
  }
  const { pulls, problems } = known;
  const groups = pullGroups(pulls);
  const accounts = new Set(pulls.map(({ account }) => account));
  return (
    <div className={styles.page}>
      <div className={styles.content}>
        {problems.map((problem) => (
          <p key={problem} role="status" className={styles.problem}>
            <TriangleAlert aria-hidden />
            <span>{problem}</span>
          </p>
        ))}
        {groups.length === 0 && problems.length === 0 && (
          <EmptyState
            icon={CircleCheck}
            title="No Pull Requests"
            description="Those that concern the accounts signed in to the GitHub CLI show here."
          />
        )}
        {groups.map(({ group, title, pulls }) => (
          <section key={group} aria-label={title}>
            <h2>{title}</h2>
            <ul>
              {pulls.map((pull) => (
                <Pull
                  key={`${pull.account} ${pull.url}`}
                  pull={pull}
                  showsAccount={accounts.size > 1}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
