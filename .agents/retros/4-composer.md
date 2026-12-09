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
| 6 | The user set a one-hour limit for the rest of the milestone and wants nothing dropped. | — | The handoff assigned three parallel plans, then three parallel work/review sessions in one checkout. The implementations overlap, so they landed as one commit. |
| 7 | Concurrent work leaves the shared TypeScript files unformatted and imports unsorted until integration. | Two lint-only attempts. | Run `npm --prefix cmd/ox/web run fix` once after the parallel reviews, then stage and run `make test-web`. Use targeted edits during concurrent stages; stage shared files jointly. |
| 8 | Desktop/phone builds and the Simulator cannot be driven concurrently from three work sessions in one checkout. | One integrated manual verification stage. | The work sessions ran focused unit checks and left browser and Simulator checks to one integrated stage. It checked all three tasks, updated their work logs, and the orchestrator ran the full web suite. |
| 9 | The closing comparison's exact selectors for settings and skills had drifted from the rendered accessible names and command text. | Four failed capture combinations; one capture repair stage. | Fixed scene selectors, not client behavior or references. Re-executed only the three affected scenes; all eight missing pairs then captured and were reviewed. |

## Numbers

| Task | Rating | Commit | Sessions |
| ---- | ------ | ------ | -------- |
| 1 Composer | Medium | `35f6ed51` | 3 (plan, work stopped once by the user and resumed, review fixing one flaky test) |
| 2–4 Controls, approvals, drafts and attachments | Medium, Medium, Hard | `d2246367` | 9 (three plans, three work, three reviews) + one integrated manual verification |
| Draft model picker | Easy | `e2e59bd6` | 3 |
| Capture repair | Easy | `4561239f` | 1 |
