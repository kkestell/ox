# Unread sessions

## Scope and coverage

Reviewed the uncommitted changes in the `unread-sessions` worktree against base
`25b8bcc` (`git merge-base origin/main HEAD`, also `HEAD`), against the plan
`agents/plans/2026-12-04-unread-sessions.md`, with its "Requirement changes"
and its three "Check your assumptions" entries as the user settled them. The
change also carries the `apple/iOS/test.py` fix for #383 and the user's new
UI-test rule in `AGENTS.md` ("Verification"), which was checked only for how it
reads against the rest of that section.

Gaps:

- No UI tests ran, by the user's instruction for this change. The Mac UI tests
  and the Mac and iPhone looks at Ox.app did not run.
- The plan's check that returning to the sidebar on iPhone clears the selection
  was not made. The iPhone seen condition is `scenePhase == .active` with a
  live transcript of the selection; if SwiftUI's compact `NavigationSplitView`
  keeps the selection after Back, a session left selected would be marked read
  while the user looks at the sidebar. Unconfirmed: it needs the iPhone
  screenshot or a UI test, neither of which could run.

## Summary

| ID | Severity | Category     | Action | Status   | Title                                                                  |
| -- | -------- | ------------ | ------ | -------- | ---------------------------------------------------------------------- |
| F1 | Medium   | Requirements | Fix    | Resolved | Deleting a creator shows the started sessions' earlier turns as unread |
| F2 | Medium   | Testing      | Record | Resolved | No Mac or iPhone UI test covers the unread mark                        |
| F3 | Low      | Intent       | Fix    | Resolved | The commit claims the #383 fix, which main already carries             |

## F1. Deleting a creator shows the started sessions' earlier turns as unread

Medium · Requirements · Fix · `internal/server/session.go:539`

A top-level session that another session started with
`create_top_level_session` records `finished` for every turn, but its `read`
never moves, because `markRead` returns early while it reports to its creator.
`unreadLocked` then decides unread only from `finished > read` and whether the
session reports to anyone now. Once the creator is deleted, every turn the
started session finished while it reported counts as unread.

No event announces this, so live clients see nothing. The next
`workspace/list`, on Ox.app's next launch or reconnect, or the next `oxd`
restart, shows every such session unread at its last reported turn. The
approved "Unread sessions" requirement marks a turn that ends in a session that
does not report to another session, and the settled assumption 2 says only the
turns after the creator's deletion show unread. Deleting an orchestrating
session that started several top-level sessions is the case the user chose to
keep quiet, and it brings back a mark on each of them.

### Evidence

Traced in the source. `update` sets `sess.finished = position` for a recorded
`result` or `exited` whatever the session reports to
(`internal/server/session.go:505`). `markRead` returns before touching `read`
when `reportsToLocked(sess) != nil`. `reportsToLocked` returns
`s.sessions[creator]`, which is nil after `finishDelete` removes the creator, so
`unreadLocked` returns the old `finished`. `finishDelete` recomputes nothing for
the sessions that reported to the deleted one. After a restart, `Workspaces()`
loads `Finished` from the events and `Read` from `reads`, where the started
session has no row, with the same result. `TestUnread` deletes the creator and
goes straight to the next turn, so it never lists the started session in
between.

### Action

Keep a reporting session's turns read as they end: in `update`, when a
recorded `result` or `exited` advances `finished` for a session whose
`reportsToLocked` is not nil, advance `read` to the same position and store it
with `SetRead`, in the same critical section. A session that later becomes
user-driven then starts with every earlier turn read, in memory and after a
restart, and its next turn is the first unread one. `unreadLocked` stays the
one rule.

Test: extend `TestUnread` in `internal/server/mcp_test.go`. After destroying
the creator and before `sendTurn` on the started session, assert that
`workspace/list` lists no `unread` for it; after the restart, the existing
assertion on the started session still holds.

## F2. No Mac or iPhone UI test covers the unread mark

Medium · Testing · Record · `apple/Sources/Ox/SidebarView.swift:377`

The change adds a mark and a ", Unread" accessibility value to the sidebar row
on Mac and iPhone, and clears the mark when the session is on screen. `AGENTS.md`
("Verification") requires a change to Ox.app's UI to add or update the Mac and
iPhone UI tests that cover it. No UI test was added or changed: `apple/macOS/Tests`
and `apple/iOS/Tests` have no diff, and nothing in them reads ", Unread". The
OxKit tests cover the store's decisions, not the row the user sees or the
iPhone seen condition left unconfirmed under Gaps.

### Evidence

`git diff --stat -- apple/iOS apple/macOS` shows only `apple/iOS/test.py`.
`grep -n Unread apple/macOS/Tests/*.swift apple/iOS/Tests/*.swift` finds
nothing.

### Action

Recorded, by the user's decision, since UI tests cannot run for this change:
#386 adds the Mac UI test, and #387 adds the iPhone UI test, including Back to
the session list, which settles the selection question under Gaps. Each test
checks that a session whose turn has ended lists with ", Unread" in its row's
accessibility value, and that opening it drops ", Unread".

## Checks run

From the implementing session's report: `make test`, `make mac-test`, and
`make ios` passed on the final tree, and the iPhone test
`testOpenSessionsAndComposeWithReturn` passed after the `apple/iOS/test.py`
fix. This review ran no checks.

Missing, by the user's instruction for this change:

- The Mac UI tests that reach the sidebar (`make mac-ui ONLY=…`).
- The look at Ox.app on Mac and on the iPhone simulator, including the plan's
  check that Back on iPhone clears the selection.

## Verification 1

Checked the uncommitted working tree on base `25b8bcc` by tracing the source.
No checks ran here; `make test` passed after the fix, per the fix session's
report.

| ID | Status   | Evidence                                                                                                                                                                                                                                                                                                                         |
| -- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `update` (`internal/server/session.go:513`) advances and stores `read` with `finished` for a session that reports to another, in the same critical section, so it is never unread before its creator goes and starts read after. `TestUnread` (`internal/server/mcp_test.go:2408`) lists the started session with no `unread` after the creator is deleted. |
| F2 | Resolved | Recorded as #386 (Mac) and #387 (iPhone), both open. The user labeled them `enhancement`.                                                                                                                                                                                                                                        |

No new findings. The added store write runs under `Server.mu` once per turn of
a reporting session, as `markRead`'s does.

## F3. The commit claims the #383 fix, which main already carries

Low · Intent · Fix · commit `fac0cfe`

After the rebase, the commit's `apple/iOS/test.py` diff only adds the optional
test names. The wait for the "Hello." session's title came to `main` with #380
("Show Workspaces and Archived as sidebar sections", `abf08ea`), which did not
close #383. The commit message still says the change makes `test.py` wait for
the title, and a pull request built on it with `Fixes #383` would credit the
wrong change.

### Evidence

`git diff fac0cfe^ fac0cfe -- apple/iOS/test.py` shows only the `only`
argument and `-only-testing`. `git show fac0cfe^:apple/iOS/test.py` already has
`label = wait_idle(address, empty["session_id"])`, from `abf08ea`. #383 is open.

### Action

Amend the commit message's last paragraph to say only that `test.py` takes the
test names to run, and leave `Fixes #383` out of the pull request. Close #383
as fixed by #380.

## Verification 2

Checked rebased commit `fac0cfe` on `19b22c0` by tracing the source. No checks
ran here; `make test`, `make mac-test`, and `make ios` passed on the rebased
tree, per the parent session's report.

| ID | Status   | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `update` keeps the read-as-it-ends rule after the rebase. #385 removed the `send_message` suppression from `report` and calls it on every update, but left `reportsTo` and `reportsToLocked` unchanged: a child's parent or a started session's creator while it is a member, otherwise nil. A non-nil recipient still receives every turn's report, so nil still means exactly "results go to no other session". |
| F2 | Resolved | #386 and #387 remain open.                                                                                                                                                                                                                                                                                                                                                                                                                      |

The conflict resolutions keep both sides. In `apple/Sources/Ox/SidebarView.swift`,
`SessionRow` keeps `main`'s `family` and `toggle` and its custom `==`, which
now also compares `unread`, so the row redraws when the mark changes; the one
caller passes all three. In `apple/Sources/OxKit/Wire.swift`, `main`'s
`.workspaceCreate: .workspace` reply stays, and `.sessionMarkRead` joins the
`.done` replies.

New finding: F3.

## Verdict

`Ready to commit`: F3 is resolved by the amended commit message, a pull
request without `Fixes #383`, and #383 closed as fixed by #380. F1 is fixed, and F2 is recorded in #386 and #387. The Mac UI tests
and the Mac and iPhone looks at Ox.app did not run, by the user's instruction
for this change.
