import { expect, test } from "bun:test";
import type { PullRequest, PullRequestGroup } from "../../src/shared/oxd";
import type { Draft } from "../../src/web/groups";
import type { SessionSummary } from "../../src/web/session";
import {
  needing,
  pullDetail,
  pullGroups,
  pullName,
  pullPrompt,
  pullTarget,
} from "../../src/web/pulls";

const pull = (number: number, group: PullRequestGroup): PullRequest => ({
  url: `https://github.com/o/r/pull/${number}`,
  title: `Change ${number}`,
  author: "me",
  account: "me",
  group,
  reason: "Required check failed",
  session: null,
  workspace: null,
});

test("the groups that have any show in order, each in the order told", () => {
  const pulls = [pull(1, "waiting"), pull(3, "fix"), pull(2, "fix")];
  const shown = pullGroups(pulls).map(({ group, pulls }) => [
    group,
    pulls.map(({ title }) => title),
  ]);
  expect(shown).toEqual([
    ["fix", ["Change 3", "Change 2"]],
    ["waiting", ["Change 1"]],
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

test("a row leaves out what the user can tell without it", () => {
  const own = pull(1, "fix");
  expect(pullDetail(own, [own])).toBe("o/r#1 · Required check failed");
  const review = { ...pull(2, "review"), author: "bob", reason: null };
  expect(pullDetail(review, [review])).toBe("o/r#2 · bob");
  const work = { ...pull(3, "fix"), account: "work", author: "work" };
  expect(pullDetail(review, [review, work])).toBe("o/r#2 · bob · as me");
});

test("a session's first prompt has what its agent can't tell on its own", () => {
  const own = pull(1, "fix");
  expect(pullPrompt(own, [own])).toBe(own.url);
  const review = { ...pull(2, "review"), author: "bob" };
  expect(pullPrompt(review, [review])).toBe(`Review ${review.url}`);
  const all = [review, { ...own, account: "work" }];
  expect(pullPrompt(review, all)).toBe(`Review ${review.url} as me`);
});

test("a pull request opens its session, its draft, a new one or GitHub, in that order", () => {
  const session = { id: "4" } as SessionSummary;
  const sessions = new Map([["4", session]]);
  const review = { ...pull(1, "review"), session: 4, workspace: "/r" };
  const draft = { id: "d", pull: review.url } as Draft;
  const drafts = new Map([["d", draft]]);
  const workspaces = [{ path: "/r", name: null }];
  const target = pullTarget;
  expect(target(review, sessions, drafts, workspaces)).toEqual({
    kind: "session",
    session,
  });
  const deleted = new Map();
  expect(target(review, deleted, drafts, workspaces)).toEqual({
    kind: "draft",
    id: "d",
  });
  expect(target(review, deleted, new Map(), workspaces)).toEqual({
    kind: "new",
    cwd: "/r",
  });
  expect(target(review, deleted, new Map(), [])).toEqual({ kind: "github" });
});
