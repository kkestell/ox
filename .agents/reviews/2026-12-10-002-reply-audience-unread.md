# Review: Preserve unread replies through parent-only child turns

## Scope and coverage

Reviewed only the staged F2 fix for the Coral finding on PR #589, against `.agents/plans/2026-12-10-001-reply-audience.md` and `.agents/reviews/2026-12-10-001-reply-audience.md`. Traced the session goroutine's audience and quietness decisions, unread and read watermarks, publication under the server lock, persisted history, schema migration, and reconstruction of sessions from stored events. Checked the affected protocol, architecture, and interface guides, and the client's existing handling of unread notifications and session lists.

The same `marksUnread` decision now determines the live watermark and is persisted atomically with the event. A parent-only child result or exit leaves both watermarks unchanged; a later explicit mark-read still clears the original user or shared reply. Quietness retains its independent meaning. The migration uses exactly the former `Finished` query's predicate for existing history and leaves existing `reads` rows intact. The client takes its unread position from the daemon, independent of result quietness, so no client change is needed.

Gaps:

- The review did not repeat live harness or browser checks; no harness or client code changed. The original review records the unresolved live-suite failures.
- F2 preserves unread positions across upgrade; it does not reconstruct replies already marked read by the former behavior.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Low | Testing | Fixed | Store test omitted normal reopen and upgrade with existing read positions |

## F1. Store test omitted normal reopen and upgrade with existing read positions

Low · Testing · Fixed · `internal/store/store_test.go:406`

The staged server regression test creates a fresh server on the same open store. The staged store regression test closes and opens the database only after dropping both `marks_unread` and `reads`. Neither exercises the migration path a current installation uses, nor verifies that opening a database already carrying the new event metadata leaves its decisions unchanged.

### Evidence

`TestUnread` calls `fakeServer(t, st, 1)` after closing the server, without opening a new store. `TestReads` verified `Finished` before closing and then removed both columns/tables governing the two migration decisions before reopening. A migration that rewrote the new flags on each open, skipped their backfill when `reads` already existed, or reset existing read positions could therefore escape the regression tests.

### Fix

Extended `TestReads` in place. First reopen the current database and assert the recorded unread decisions and both read positions are unchanged. Then remove only `marks_unread` and reopen: the prior nonquiet-result predicate determines `Finished`, while the existing read and unread sessions retain their previous read positions. Finally retain the original migration check for a database predating read positions. All assertions use the public `Store.Workspaces` interface after `Store.Open`.

## Checks run

- `make test-go` — passed formatting, lint, static checks, and the race-enabled Go suite, including the extended `TestReads`.
- `git diff --check` and `git diff --cached --check` — clean.

## Verdict

F2 preserves earlier unread user and shared replies in live state and in stored history without changing quietness or report delivery. No production defect found. F1 closes the remaining migration and reopen coverage gap.
