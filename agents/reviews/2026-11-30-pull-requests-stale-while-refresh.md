# Review: show the last pull request list at once and refresh it in the background

## Scope and coverage

Uncommitted changes in the worktree on branch `pull-requests-stale-while-refresh`, against base `06a0775` (`git merge-base origin/main HEAD`), checked against `agents/plans/2026-11-30-pull-requests-stale-while-refresh.md`. Files: `internal/github/github.go`, `internal/github/github_test.go`, `cmd/ox/web/src/PullRequests.tsx` (comment only), `docs/functional-requirements.md`, `docs/protocol.md`, `docs/architecture.md`.

The change touches no session state owner, protocol shape, persistence, or harness driving, so it was reviewed in this session with no concern reviewers.

Gaps:

- The implementer's `/ox-work` final response was not available; the checks below were run by this review on the current tree.

## Summary

No findings.

The change delivers the plan's Goal. `PullRequests` answers from `last` under `mu` and holds the lock only to read or swap fields; only calls made before the first fetch lands wait, on the `refresh` channel captured under the lock, so no caller can miss its close. `refresh` is set only by `PullRequests` and cleared only by `refreshLast`, both under `mu`, so at most one fetch runs, and fetch starts are at least `maxAge` apart because age is measured from the start time. A background fetch starts only in answer to a call, so **Pull request updates** keeps "not at all while none does". **Pull request list** and **GitHub sign-in** return the same values as before. The requirement, protocol, and architecture edits match the plan word for word. `TestStaleListingRefreshed` waits on the server receiving the refresh and on the listing changing, not on time, and checks no second fetch overlaps.

## Checks run

- `go test -race -count=20 ./internal/github/`: passed.
- `go test -race -run PullRequests ./internal/server/`: passed.
- `make test`: passed.
- `dprint check` on `docs/*.md`: passed.
- `make e2e`, `make live`: skipped; the page sends and shows the same thing, and the change does not alter how Ox drives Claude Code.

## Verdict

`Ready to commit`.
