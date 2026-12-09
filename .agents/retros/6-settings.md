# Milestone 6 retro

Milestone orchestrator: `fVqKoBwsNma`, in its Ox worktree on branch
`ox/fVqKoBwsNma`.

## Issues

| # | Issue | Cost | Fix or proposal |
| - | ----- | ---- | --------------- |
| 1 | `/ox-milestone` still says to work on `main`, but Ox started the orchestrator in its own worktree, and `main` is checked out in `/Users/kyle/projects/ox`. Same as milestone 4's issue 1. | None. | Tasks commit on `ox/fVqKoBwsNma`, which started at `main` (`133ecd9`); at sign-off the branch is rebased onto `origin/main` and pushed with `git push origin HEAD:main`. Proposed again: `/ox-milestone` says "commit on the worktree's branch and push it to `main`". |
| 2 | The user's UI tweaks in `133ecd9` departed from the references; without a record, the closing check would flag them. | None. | Recorded them in the reference README's departures before the first task. |
