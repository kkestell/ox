# Milestone 4 retro

Milestone orchestrator: `Lqw1Lp1PzBC`, in its Ox worktree on branch
`ox/Lqw1Lp1PzBC`.

## Issues

| # | Issue | Cost | Fix or proposal |
| - | ----- | ---- | --------------- |
| 1 | `/ox-milestone` says to work on `main` and commit there, but Ox started the orchestrator in its own worktree on `ox/Lqw1Lp1PzBC`, and `main` is checked out in `/Users/kyle/src/ox`, so this worktree cannot check it out. Children start in this worktree. | None. | Tasks commit on `ox/Lqw1Lp1PzBC`, which started at `main` (`aacc5437`); at sign-off the branch is rebased onto `origin/main` and pushed with `git push origin HEAD:main`. Proposed: `/ox-milestone` says "commit on the worktree's branch and push it to `main`". |

## Numbers

| Task | Rating | Commit | Sessions |
| ---- | ------ | ------ | -------- |
