# Review: Create a session with its first prompt

## Scope and coverage

Uncommitted changes in the worktree on branch `create-with-first-prompt`, base `b515ce1`, against `agents/plans/2026-12-04-create-with-first-prompt.md`. The change resolves #289 and #260.

Reviewed: `internal/server/create.go`, `methods.go`, `session.go`, `worktree.go`, `server.go`, `mcp.go`; `apple/Sources/OxKit/Store.swift`, `NewSession.swift`, `Chat.swift`; `apple/Sources/Ox/TranscriptView.swift`, `Commands.swift`; the word-for-word requirements diff; the docs' references to the removed paths.

Gaps:

- No concern-reviewer child sessions, at the user's instruction to conserve usage. Lifecycle, boundaries, and construction were checked in this session from the source only.
- Test files were not read line by line; their coverage is taken from the plan's test plan and the suites passing.
- The Mac UI tests, the iPhone UI tests, and `make live` were not run, at the user's instruction.

## Summary

| ID | Severity | Category      | Action | Status   | Title                                                     |
| -- | -------- | ------------- | ------ | -------- | --------------------------------------------------------- |
| F1 | Medium   | Testing       | Record | Resolved | Mac UI tests skipped; two `SidebarTests` failed at launch |
| F2 | Low      | Documentation | Fix    | Resolved | Architecture says a missing branch runs in the workspace  |
| F3 | Low      | Documentation | Fix    | Resolved | Stale comment says top-level sessions are held unpublished |

## F1. Mac UI tests skipped; two `SidebarTests` failed at launch

Medium · Testing · Record · `apple/macOS/Tests/`

The plan names `NewSessionTests`, `ComposerTests`, and `SidebarTests` as the Mac UI checks for this change. They were skipped at the user's instruction. On their last run, two `SidebarTests` failed because Ox.app had no process at launch.

### Evidence

The parent session's brief.

### Action

Recorded as #371, as the user asked: worst cost, that sidebar regressions go unobserved; waits on reproducing the launch failure with `make mac-ui ONLY=SidebarTests`.

## F2. Architecture says a missing branch runs in the workspace

Low · Documentation · Fix · `docs/architecture.md:277`

The "Restore on start" paragraph named `restoreWorktree` and said a missing branch runs the harness in the workspace. The change replaced both: `ensureWorktree` makes a new `ox/` branch from `HEAD`, which is also how a new session's first start makes its worktree.

### Evidence

`internal/server/worktree.go` `ensureWorktree` calls `addWorktree` when `rev-parse --verify` exits 1; `runDirectory` has no workspace fallback.

### Action

Fixed in this review: the paragraph now names `ensureWorktree` and the new-branch case. `make docs` formatted it.

## F3. Stale comment says top-level sessions are held unpublished

Low · Documentation · Fix · `internal/server/session.go:502`

The comment in `update` said a top-level session another session starts is held outside membership until it accepts its first input. `createTopLevel` now publishes at admission; only `addChild` holds a session unpublished.

### Evidence

`createTopLevel` calls `publishLocked` before posting `deliverFirst`.

### Action

Fixed in this review: the comment now names only child sessions.

## Checks run

- `go test -race ./...`: passed (cached), then `go test -race ./internal/server/` after F3's edit: passed.
- `cd apple && swift test`: 225 tests passed.
- `make docs`: formatted `docs/architecture.md`.
- Not run, at the user's instruction: Mac UI tests (#371), `apple/iOS/test.py`, `make live`.

## Verdict

Ready to commit. F2 and F3 are fixed; F1 is recorded as #371. The requirements diff matches the plan word for word. Mac UI, iPhone UI, and live checks were skipped at the user's instruction.
