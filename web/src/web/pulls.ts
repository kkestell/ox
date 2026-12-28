// The pull requests that concern the user, as the page groups them. No DOM
// here, so tests run it under Bun.

import type { Draft } from "./groups";
import type { SessionId, SessionSummary } from "./session";
import type { PullRequest, PullRequestGroup, Workspace } from "../shared/oxd";

/** The groups, the most pressing first, by what they ask of the user. */
const titles: readonly (readonly [PullRequestGroup, string])[] = [
  ["fix", "Yours to Fix"],
  ["replies", "Replies and Re-reviews"],
  ["merge", "Ready to Merge"],
  ["review", "Reviews to Do"],
  ["waiting", "Waiting on Others"],
];

/** The groups that have any of `pulls`, with their titles. */
export function pullGroups(pulls: readonly PullRequest[]) {
  return titles
    .map(([group, title]) => ({
      group,
      title,
      pulls: pulls.filter((pull) => pull.group === group),
    }))
    .filter(({ pulls }) => pulls.length > 0);
}

/**
 * How many of `pulls` need the user. One that concerns two of the user's
 * accounts counts once.
 */
export function needing(pulls: readonly PullRequest[]) {
  return new Set(
    pulls.filter(({ group }) => group !== "waiting").map(({ url }) => url),
  ).size;
}

/** What GitHub calls the pull request at `url`: `owner/name#7`. */
export function pullName(url: string) {
  const [, owner, name, , number] = new URL(url).pathname.split("/");
  return `${owner}/${name}#${number}`;
}

/** What is known of `pull` beside its title: its name, its people and why it is listed. */
export function pullDetail(pull: PullRequest, pulls: readonly PullRequest[]) {
  const { url, author, account, reason } = pull;
  return [
    pullName(url),
    author === account ? null : author,
    severalAccounts(pulls) ? `as ${account}` : null,
    reason,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/**
 * The first prompt of a session for `pull`, for the user to add to. It names
 * the account when `pulls`, all of them, concern several, since the agent has
 * to pick one.
 */
export function pullPrompt(pull: PullRequest, pulls: readonly PullRequest[]) {
  const { url, author, account } = pull;
  const task = author === account ? url : `Review ${url}`;
  return severalAccounts(pulls) ? `${task} as ${account}` : task;
}

function severalAccounts(pulls: readonly PullRequest[]) {
  return new Set(pulls.map(({ account }) => account)).size > 1;
}

/** What the page opens for a pull request, which has no session if it isn't one. */
export type PullTarget =
  | { kind: "session"; session: SessionSummary }
  | { kind: "draft"; id: string }
  /** A new draft in the workspace at `cwd`. */
  | { kind: "new"; cwd: string }
  | { kind: "github" };

/**
 * What `pull` opens: its session, or else the draft of one, or else a new one
 * where its repository is, or else its page on GitHub.
 */
export function pullTarget(
  pull: PullRequest,
  sessions: ReadonlyMap<SessionId, SessionSummary>,
  drafts: ReadonlyMap<string, Draft>,
  workspaces: readonly Workspace[],
): PullTarget {
  const session = sessions.get(String(pull.session));
  if (session) return { kind: "session", session };
  const draft = drafts.values().find((draft) => draft.pull === pull.url);
  if (draft) return { kind: "draft", id: draft.id };
  const workspace = workspaces.find(({ path }) => path === pull.workspace);
  return workspace ? { kind: "new", cwd: workspace.path } : { kind: "github" };
}
