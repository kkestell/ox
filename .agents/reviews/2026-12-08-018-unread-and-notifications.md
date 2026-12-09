# Review: Unread and notifications

## Scope and coverage

Reviewed the staged implementation against
`.agents/plans/2026-12-08-013-unread-and-notifications.md`, including its three
answered assumptions and task 7 of `docs/dev/web-ui/milestones/2-sidebar.md`.
Traced attention changes, the RPC and store lifecycle, notification dispatch
and withdrawal, the daemon's unread and approval events, and the stand-in and
new tests. There is no separate brief.

Gaps:

- System notification permission, display, and focus behavior in desktop
  Chrome and Safari were not exercised against the actual OS notification
  center. The browser tests stub the Notification API. The work log records
  the iOS Simulator check for marking read; it was not repeated for this review.

## Summary

| ID | Severity | Category    | Fix   | Title                                        |
| -- | -------- | ----------- | ----- | -------------------------------------------- |
| F1 | Medium   | Correctness | Fixed | Reconnect marks a session read before reload |

## F1. Reconnect marks a session read before reload

Medium · Correctness · Fixed · `cmd/ox/web/src/calls.ts:25`

Returning to a hidden page opens a new connection and reloads the selected
session. If that session had previously loaded, `loadSelected` retained the
`loaded` status rather than setting `loading` again. The new workspace listing
could therefore trigger `markRead` while the fresh `session/get` was still
pending, even if the reload eventually failed. This removes the unread mark
without the page receiving the turn the position refers to, contrary to the
plan's load requirement.

### Evidence

The reconnect handler sends `workspace/list` and `session/get`, and the former's
reply updates the store. `readThrough` accepts `loaded` for the selected ID
regardless of which connection loaded it. A focused regression check modified
the reload's `session/get` to request a missing session while the listing still
held the selected ID. Both Playwright projects recorded a mark for the unread
position and displayed “Can’t Load Session”.

### Fix

Enter `loading` on every selected-session load, not just when the ID changes.
The regression test starts with a loaded session, receives another turn while
hidden, refuses the reload on return, and verifies the new position is not
marked read and the row remains unread. The existing successful reconnect and
marking-read tests exercise the successful path.

## Checks run

- Created a detached worktree at `HEAD` (`f36dc13`), installed its dependencies
  with `npm ci` and copied the new Playwright spec to it. Ran the marking-read
  test in both projects; both failed because the base sent no mark. The other
  new tests require interfaces added by this change (`readThrough`,
  `createNotices`, or the fixture's `notify`), so they cannot build against the
  base. Removed the detached worktree afterward.
- Ran the reconnect-refusal regression before the fix; both projects failed
  on the unexpected mark request.
- `make test-web` after the fix: lint and type checks passed, 50 Vitest tests
  passed, and 70 Playwright tests passed with 10 layout-specific skips.

## Verdict

F1 is fixed. The reviewed code follows the approved unread and notification
behavior, with native desktop notifications still requiring manual verification.
