# Review: make every check pass reliably

## Scope and coverage

Reviewed the uncommitted changes on branch `fix-failing-tests` against base
`d554cc0` (`git merge-base origin/main HEAD`), checked against
`agents/plans/2026-12-03-reliable-checks.md`. Files: `internal/server/worktree.go`,
`internal/server/create.go`, `internal/server/worktree_test.go`,
`internal/ur/engine/stream.go`, `internal/ur/engine/main.go`,
`internal/ur/ur_test.go`, `apple/iOS/Tests/PhoneUITests.swift`,
`docs/architecture.md`, `docs/functional-requirements.md`.

Issues the change resolves:

- #254: `worktreeGit` serializes every git command in `oxd` that reads or
  changes worktree registrations: `addWorktree` from its `worktree list`
  onward, `abandonWorktree`'s discard, and `removeWorktree`. No other code in
  `oxd` runs `git worktree` (the only other git call is `rev-parse` in
  `methods.go`). The lock is never taken under `Server.mu` and never taken
  twice on one path. With the lock removed from `addWorktree`, both
  concurrent-creation tests fail on the overlap check in 3 of 10 runs, so the
  tests guard the fix.
- #301: `run.launch`'s cleanup waits on `Reaped` after `Stop`. The cleanup is
  registered after `start`'s `t.TempDir` calls, so it runs before they are
  removed, and `Stop` kills `ur` after `killAfter`, so the wait ends.
  `deliverOutput` queues without blocking the reader, so `Reaped` closes with
  no one draining `Events`.
- #328: the test finds the file viewer as a text view by its value.
- #52: `client.post` retries 429, 5xx, and a failed `Do` with the context
  live, up to three attempts, honoring `Retry-After` from 0 to 60 seconds;
  a 200 response is never retried. The wait selects on the turn's context,
  which `finish` and `engine.stop` cancel. `ur -ask` gets the same retry,
  bounded by oxd's title limit. `TestRetry` and `TestAsk` cover each case the
  plan lists.

The **Ur sessions** requirement matches the plan's approved text word for word.
The architecture table and **Worktrees** step 2 state the new lock.

Gaps:

- The plan's bounded load loops for #254 and #301 were not rerun; the fixes
  were judged from the source and the overlap test above.

## Summary

| ID | Severity | Category    | Action   | Status | Title                                           |
| -- | -------- | ----------- | -------- | ------ | ----------------------------------------------- |
| F1 | Low      | Process I/O | Rejected | —      | A failed title's log line carries retry notices |

## F1. A failed title's log line carries retry notices

Low · Process I/O · Rejected · `internal/ur/ask.go:40`

`ask` returns `ur -ask`'s whole stderr as its error. When a title request
fails after retries, that error holds each `…; retrying in …` line before the
final error, and oxd logs all of it as one `title:` line.

### Evidence

`internal/ur/ask.go:40` returns the trimmed stderr; `internal/server/title.go:117`
logs it. A successful retry's stderr is discarded.

### Action

Rejected: the text reaches only oxd's log, under the session's ID, and records
each attempt, which is what the plan asks the retry lines to do.

## Checks run

- From the implementer's final response, run on the final tree and passed:
  `make test`, `make live`, `make mac-test`, `make ios`,
  `apple/iOS/test.py`.
- `go test -count=10 -run '^(TestWorktreeCreationsInTwoWorkspaces|TestWorktreeCreationsWithOneID)$' ./internal/server/`
  with `worktreeGit` removed from `addWorktree`: 3 failures on "two worktree
  adds ran at once". The edit was reverted.

## Verdict

Ready to commit. No `Fix` or `Record` findings; F1 is rejected.
