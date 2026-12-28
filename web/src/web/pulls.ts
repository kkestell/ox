// The pull requests that concern the user, as the page groups them. No DOM
// here, so tests run it under Bun.

import type { PullRequest, PullRequestGroup } from "../shared/oxd";

/** The groups, the most pressing first, by what they ask of the user. */
const titles: readonly (readonly [PullRequestGroup, string])[] = [
  ["fix", "Your pull requests to fix"],
  ["replies", "Replies and re-reviews"],
  ["merge", "Ready to merge"],
  ["review", "Reviews to do"],
  ["waiting", "Waiting on others"],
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
