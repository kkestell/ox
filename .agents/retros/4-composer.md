# Milestone 4 retro

Milestone orchestrator: `Lqw1Lp1PzBC`, in its Ox worktree on branch
`ox/Lqw1Lp1PzBC`.

## Issues

| # | Issue | Cost | Fix or proposal |
| - | ----- | ---- | --------------- |
| 1 | `/ox-milestone` says to work on `main` and commit there, but Ox started the orchestrator in its own worktree on `ox/Lqw1Lp1PzBC`, and `main` is checked out in `/Users/kyle/src/ox`, so this worktree cannot check it out. Children start in this worktree. | None. | Tasks commit on `ox/Lqw1Lp1PzBC`, which started at `main` (`aacc5437`); at sign-off the branch is rebased onto `origin/main` and pushed with `git push origin HEAD:main`. Proposed: `/ox-milestone` says "commit on the worktree's branch and push it to `main`". |
| 2 | Task 1's work session ran AXe for the Simulator check from `/Users/kyle/src/ox/.state/ios/axe`, another checkout's state. The user stopped it and asked for a proper install. | One stopped work turn. | The session installed AXe 2.2.0 at `~/.local/opt/axe`, on `PATH` as `~/.local/bin/axe`; Homebrew's formula is blocked by outdated Command Line Tools. |
| 3 | The phone test in `tests/transcript.spec.ts` for long history failed once on its final Home scroll during task 1's work and passed its rerun. Trace: `/tmp/ox-composer-long-history-home-failure.zip`. | One rerun. | The user allows no flaky tests: Fixed in task 1's review: the test pressed Home again before the previous native scroll ended; it now waits for `scrollend` and no longer assumes a transcript height. |
| 4 | Stage sessions save traces, logs, and captures in `/tmp`, which the user rejects. | One user turn. | The orchestrator moved the trace to `.state/traces/` and messaged the review session mid-run, unasked. |
| 5 | The orchestrator split the milestone into 8 component-sized tasks, repeating milestone 3's per-task session overhead. | One user turn. | The user chose 4 tasks: composer; composer controls (status line, settings menu, command menu); approvals (permission card, question form); new session (drafts, image paste, attachments). Fixed: `/ox-milestone` sizes a task to one session and splits a milestone into the fewest such tasks (`46d86697`, installed). |
| 6 | The user set a one-hour limit for the rest of the milestone and wants nothing dropped. | — | The running task 2 plan widened to every remaining rule (controls, approvals, new session, attachments) as one Hard task; work runs on Astra. |

## Numbers

| Task | Rating | Commit | Sessions |
| ---- | ------ | ------ | -------- |
| 1 Composer | Medium | `35f6ed51` | 3 (plan, work stopped once by the user and resumed, review fixing one flaky test) |
