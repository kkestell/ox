# Ox development workflow

The skills keep the user's decisions few and visible, keep each role in its own
context, and leave records of the work in `agents/`.

| Skill | Role | Record |
| ----- | ---- | ------ |
| [`ox-dev-plan`](../.claude/skills/ox-dev-plan/SKILL.md) | Settle the design and bring product questions to the user. | `agents/plans/` |
| [`ox-dev-work`](../.claude/skills/ox-dev-work/SKILL.md) | Implement a plan or repair a review's findings. | The change itself |
| [`ox-dev-review`](../.claude/skills/ox-dev-review/SKILL.md) | Judge the change independently and verify its repairs. | `agents/reviews/` |
| [`ox-dev-audit`](../.claude/skills/ox-dev-audit/SKILL.md) | Find structures that let classes of defects happen. | `agents/audits/` |
| [`ox-dev-sweep`](../.claude/skills/ox-dev-sweep/SKILL.md) | Find defects across the whole repository. | `agents/audits/` |
| [`ox-dev-docs`](../.claude/skills/ox-dev-docs/SKILL.md) | Correct documentation and propose requirement edits. | `agents/audits/` |

A child on a harness without skills, such as Ur, reads the skill's `SKILL.md`.

## Worktrees

The main checkout stays on `main` and only pulls. Each change runs in its own
Ox worktree session, on one branch, landing as one pull request. Before the
first commit, the top-level agent renames the branch with `git branch -m <slug>`.
A session that finds uncommitted work outside its brief, other than its
siblings', stops and reports it to the session that started it. Sessions learn
of other changes from `git fetch`, `git log origin/main`, and `gh pr list`, and
resolve conflicts at rebase.

Workflow and meta work (`AGENTS.md`, the skills, audits) goes straight to `main`
when it is the worktree's only change: commit, `git fetch`,
`git rebase origin/main`, `git push origin HEAD:main`.

## Changes

The user settles direction and scope with a top-level agent, which carries the
change through child sessions started with `create_session`, naming harness,
model, and effort, and reads each child's final reply. For a code change, the
top-level agent orchestrates and edits no code.

A **small change** is one a single check observes, with no open design decision,
touching no state owner, protocol, persistence, or harness driving: copy, a
style rule, a contained bug fix with an obvious cause, or a contained change in
how Ox.app shows something. A child on Sonnet 5.5 makes it with a test and
runs its checks; the top-level agent then commits, opens, and merges as below.
When in doubt, a change is not small.

Every other change takes these steps, each in its own child session on Claude
at high effort: plan and review on Opus 5.5, work and fixes on Sonnet 5.5.

1. `/ox-dev-plan`. The user approves its requirement changes and product
   questions. The top-level agent sanity-checks the plan against the code it
   names.
2. `/ox-dev-work` on the plan.
3. `/ox-dev-review` on the uncommitted change.
4. A new session runs `/ox-dev-work fix` on the review file.
5. The reviewing session runs `/ox-dev-review verify`. Open findings go to
   another new fix session until the verdict is Ready to commit.
6. The top-level agent sanity-checks the result and the requirements diff,
   commits it with its plan and review, and rebases on `origin/main`. If the
   rebase touched the change's files or the code it calls, a work-model child
   reruns the checks; if it resolved a code conflict, the reviewer verifies the
   rebased commit. Push with `git push -u origin <slug>` and open the pull
   request.
7. Wait on `gh pr checks <N> --watch` and fix any failure's cause. Bring the
   user any decision since the plan that changes what they see. Merge with
   `gh pr merge <N> --squash`, pull in the main checkout, and, if
   `git status --porcelain` and `git diff origin/main HEAD` are empty,
   `git reset --hard origin/main` in the worktree. Archive the change's
   sessions and give the handoff.

When an approved decision turns out to need machinery the plan did not include,
bring the user its cost and the simpler alternative before building it.

## Findings

Reviews, sweeps, and audits give each finding one outcome:

- **Fix:** a confirmed defect the change introduces or worsens, or a design,
  test, or doc problem cheaper to fix than to keep.
- **Reject,** with the reason: speculative, not reached in normal use, a
  misreading of intended behavior, or cheaper to keep.
- **Record** as a `bug` issue: a defect that predates the change, or that waits
  on reproduction or on Claude Code or OpenRouter behavior. The issue states
  its worst cost, how it was found, and what it waits on.

A defect is confirmed live, from the source, or by an injected fault standing in
for a failure normal use reaches; one reproduction suffices. A race between
independent requests in which every outcome is valid is not a defect. Skip
defects an open `bug` issue records unless the change resolves it. Each audit
finding marked to plan becomes a `bug` issue linking its section; the pull
request that fixes it closes it. Close stale issues.

## Pull requests

Write for someone who uses Ox but has not read the code or plan, in plain
words. The title is the commit subject, as a user would say it. The body takes
this form and no other sections:

```markdown
One short paragraph: what was wrong or missing, and what the user sees now.

## Changes

- One bullet for each change in behavior.

## Testing

One or two sentences on what the tests cover and what was checked by hand.

Fixes #N
```

## Handoff

After the merge, the top-level agent replies in this form and nothing else:

```markdown
One or two sentences: what the change does for the user, and that its pull
request has merged.

**Pull request:** https://github.com/kkestell/ox/pull/N · **Fixes:** #N

**Files:**

- `internal/server/worktree.go` (modified)
```

List every file created or modified outside `agents/`. Omit Fixes when the
change resolves no issue.

## Periodic work

`/ox-dev-sweep` checks the repository against every requirement,
`/ox-dev-audit` finds structures behind classes of defects, and `/ox-dev-docs`
sweeps the documents. The user chooses which findings go through the steps
above, and approves every requirement change.
