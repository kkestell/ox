import { expect, test } from "bun:test";
import type { PullRequest, PullRequestGroup } from "../../src/shared/oxd";
import { needing, pullGroups, pullName } from "../../src/web/pulls";

const pull = (number: number, group: PullRequestGroup): PullRequest => ({
  url: `https://github.com/o/r/pull/${number}`,
  repository: "o/r",
  number,
  title: `Change ${number}`,
  author: "me",
  account: "me",
  group,
  reason: "A check failed.",
  session: null,
});

test("the groups that have any show in order, each in the order told", () => {
  const pulls = [pull(1, "waiting"), pull(3, "fix"), pull(2, "fix")];
  const shown = pullGroups(pulls).map(({ group, pulls }) => [
    group,
    pulls.map(({ number }) => number),
  ]);
  expect(shown).toEqual([
    ["fix", [3, 2]],
    ["waiting", [1]],
  ]);
});

test("one that needs two accounts counts once, and one that waits not at all", () => {
  const both = pull(1, "review");
  const pulls = [both, { ...both, account: "work" }, pull(2, "waiting")];
  expect(needing(pulls)).toBe(1);
});

test("a pull request goes by the name GitHub gives it", () => {
  expect(pullName("https://github.com/o/r/pull/7")).toBe("o/r#7");
});
