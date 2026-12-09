# Milestone 6 retro

Milestone orchestrator: `fVqKoBwsNma`, in its Ox worktree on branch
`ox/fVqKoBwsNma`.

## Issues

| # | Issue | Cost | Fix or proposal |
| - | ----- | ---- | --------------- |
| 1 | `/ox-milestone` still says to work on `main`, but Ox started the orchestrator in its own worktree, and `main` is checked out in `/Users/kyle/projects/ox`. Same as milestone 4's issue 1. | None. | Tasks commit on `ox/fVqKoBwsNma`, which started at `main` (`133ecd9`); at sign-off, at the user's request, the branch is rebased onto `origin/main` and lands through a pull request that merges once CI passes, then local `main` fast-forwards. Proposed: `/ox-milestone` says "commit on the worktree's branch and land it on `main` through a pull request". |
| 2 | The user's UI tweaks in `133ecd9` departed from the references; without a record, the closing check would flag them. | None. | Recorded them in the reference README's departures before the first task. |
| 3 | The closing check reported 32 findings for about six distinct differences, because it records every color per scene and scheme and repeats one difference in each. The user was alarmed by the count. | One user turn. | Proposed: `/ox-task`'s closing-check message asks for one finding per distinct difference, listing the scenes and schemes it appears in, and drops color differences inside a documented departure. |
