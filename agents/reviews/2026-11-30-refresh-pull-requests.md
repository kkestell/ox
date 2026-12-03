# Review: Keep the pull request list fresh in oxd

## Scope and coverage

Uncommitted changes in the `refresh-pull-requests` worktree on base `12648c0` (`git merge-base origin/main HEAD`), checked against `agents/plans/2026-11-30-refresh-pull-requests.md`. Files: `internal/github/github.go` and its tests, `cmd/oxd/main.go` and its test, `internal/server/methods_test.go`, `cmd/ox/web/src/PullRequests.tsx`, the e2e fixtures and `pullRequests.spec.ts`, and `docs/architecture.md`, `docs/protocol.md`, `docs/functional-requirements.md`.

The change touches no session state, protocol shape, persistence, or harness driving; it was reviewed in this session without concern reviewers. No open `bug` issue covers this code.

Gaps:

- The request did not carry `/ox-work`'s Checks. This review ran the affected Go packages and the pull request e2e spec, not the full `make test` and `make e2e`.

## Summary

| ID | Severity | Category   | Action | Status | Title                                         |
| -- | -------- | ---------- | ------ | ------ | --------------------------------------------- |
| F1 | Low      | Simplicity | Fix    | Resolved | `createPoll`'s `every` parameter has no users |

## F1. `createPoll`'s `every` parameter has no users

Low · Simplicity · Fix · `cmd/ox/web/src/poll.ts:14`

The Pull requests view was the only caller that passed `every` to `createPoll`. With it polling on every tick, all four callers (`PullRequests.tsx`, `Changes.tsx`, `FileTree.tsx`, `FileView.tsx`) use the default, so the parameter, the `ticks` counter, and the doc comment's "every `every` ticks" describe a cadence nothing uses.

### Evidence

`grep -rn "createPoll(" cmd/ox/web/src` lists four calls, none with a second argument.

### Action

Remove `every` and `ticks` from `createPoll`, so it requests on each tick of the page's clock while the page is connected and no request is in flight, and reword its comment to match. No new test: the existing clocked e2e test "the open view asks again on the next tick" and the Changes and file view polling tests already observe every-tick polling.

## Checks run

- `go vet ./internal/github ./cmd/oxd ./internal/server`: clean.
- `go test -race -count=1 ./internal/github ./cmd/oxd`: pass.
- `go test -race -count=1 -run TestListPullRequests ./internal/server`: pass.
- Spot check: making the loop return after its first fetch fails `TestListingRefreshedOnItsOwn` ("the client did not fetch twice with no call"). Reverted.
- `npm --prefix cmd/ox/web run e2e -- pullRequests`: 13 passed.
- Requirements diff matches the plan's new *Pull request updates* text word for word; *Pull request list* and *GitHub sign-in* are unchanged.
- `make live` does not apply: the change does not alter how Ox drives Claude Code.

## Verification 1

Working tree on base `12648c0` after the fix to `cmd/ox/web/src/poll.ts`. `createPoll` no longer takes `every` or keeps `ticks`. It requests on each tick unless a request is in flight or the page is not ready, which is the old behavior with `every = 1`. Its comment matches. All four callers compile without the argument.

Checks: `make test` passed (lint, Go with race, Node suites: 76 passed). `make e2e` passed: 316 passed and 4 skipped. That includes "the open view asks again on the next tick" and the Changes and file view polling tests.

| ID | Status   | Evidence                                                                              |
| -- | -------- | ------------------------------------------------------------------------------------- |
| F1 | Resolved | `every` and `ticks` removed; every-tick polling covered by the passing clocked e2e test |

No new findings.

## Verdict

`Ready to commit`.
