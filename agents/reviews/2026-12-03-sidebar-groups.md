# Sidebar groups

## Scope and coverage

Uncommitted changes on branch `sidebar-groups`, base `be40ac3` (`origin/main`), reviewed as of the working tree that holds the twelve modified Apple files, `docs/architecture.md`, and the approved requirement edit in `docs/functional-requirements.md` (Session groups, Session order, Starting a session in a workspace; Older sessions, Workspace order, and Collapsing child sessions removed). No plan file; reviewed against the parent's brief, `AGENTS.md`, and the approved requirement text.

Gaps:

- iPhone behavior was judged from the source; no iPhone run was made in this review.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                            |
| -- | -------- | ------------- | -------- | ------ | ---------------------------------------------------------------- |
| F1 | Medium   | Correctness   | Record   | Resolved | Arrow keys stop moving in the Mac sidebar once a session shows twice |
| F2 | Medium   | Documentation | Fix      | Resolved | Architecture still describes the older group and child collapse  |
| F3 | Medium   | Testing       | Fix      | Resolved | Sidebar UI test results and a look at Ox.app not yet reported    |
| F4 | Low      | Construction  | Fix      | Resolved | A workspace heading's actions are passed beside its group key    |
| F5 | Low      | Requirements  | Rejected | —      | A running child of a parked parent is not under Active           |
| F6 | Low      | Documentation | Fix      | Resolved | Architecture says Previous and Next list a session once          |

## F1. Arrow keys stop moving in the Mac sidebar once a session shows twice

Medium · Correctness · Record · `apple/Sources/Ox/SidebarView.swift:328`

A session that is not parked has two rows, one under Active and one under its workspace, and both carry `.tag(session.id)`. Selecting it highlights both rows. With the sidebar focused, Up and Down then stop working: the list moves from the selected rows, lands on a row whose tag is already selected or reselects both copies, and the selection stays where it is. A user who clicks a group heading and then uses the arrow keys, standard Mac sidebar navigation, finds them stuck.

### Evidence

A one-test XCUITest probe (`apple/macOS/test.py ProbeArrowTests`, since deleted), with two idle sessions A (older) and B in one workspace. Rows: Active B, A; alpha B, A. It clicked Active's B, then clicked the Workspaces heading twice to give the list keyboard focus (`outline hasKeyboardFocus = true`, prompt `false`). Log of window title and selected row count:

```
B/sel=2, down: A/sel=2, down: A/sel=2 (×4), up: A/sel=2 (×5)
```

The first Down reaches A, and every later Down and Up leaves the selection on A, with both of its rows selected. On `main`, each session has one row, and the list's own navigation moves row by row.

### Action

Give each sidebar row its own selection tag: the scoped row ID that `sessionRows` already builds (`"<scope>/<session>"`). The list's selection binding maps a row ID to its session for `store.select`, and maps `store.selection` back to the one row to highlight: the row the user last selected while it shows, otherwise the session's first shown row. The scope of the last-selected row is view state in `SidebarView`. It is not a copy of the store's selection, because it records only which of the session's rows is highlighted. One row highlights, as Mail's Favorites and mailbox list do for a mailbox that shows in both.

Previous and Next Session then move from the highlighted row through the rows as shown, so they match the arrow keys. `sidebarOrder` takes the highlighted row's scope, or returns row IDs, and stops dropping a session's second row. Update `orderSkipsClosedGroupsAndListsEachSessionOnce` and `nextAndPreviousSessionStopAtTheEndsAndSkipClosedGroups` for the row order. Add one Mac UI test to `SidebarTests`: with two sessions shown under Active and their workspace, focus the list, press Down three times, and expect the window title to step through each shown row in turn.

## F2. Architecture still describes the older group and child collapse

Medium · Documentation · Fix · `docs/architecture.md:561`

"Sidebar and transcript" names `sidebarTree`, `sidebar`, the older group, `Store.collapsed` as the sessions whose children the sidebar hides, and `Store.openOlder`. The change removes `sidebarTree`, `sidebar`, `openOlder`, and the older group, and `collapsed` now holds the closed `SidebarGroup`s. Its link to the "older group" points at a requirement that no longer exists.

### Evidence

`grep` over `docs/` finds the stale text at `docs/architecture.md:561-569`; `grep` over `apple/Sources` finds none of `sidebarTree`, `SidebarSection`, `openOlder`, or `toggleOlder`.

### Action

Rewrite those lines to state the current facts: `sessionGroups` builds Active, Workspaces, and Archived from oxd's order as [Session groups](functional-requirements.md#session-list) and Session order say, leaving out the targets of a delete or workspace removal in flight; `Store.collapsed` holds the groups the user closed; `sidebarOrder` lists the shown rows for Previous and Next Session, skipping closed groups, as F1's fix leaves it. No test.

## F3. Sidebar UI test results and a look at Ox.app not yet reported

Medium · Testing · Fix · `apple/Sources/Ox/SidebarView.swift`

The change alters what Ox.app shows on Mac and iPhone. `AGENTS.md` ("Verification") requires the UI tests that observe it and a look at Ox.app, read from a screenshot. The brief reports `make mac-test` passing and `make ios` building, with no UI test results or screenshot yet.

### Evidence

The brief's list of checks run.

### Action

Run only the UI tests that reach the sidebar, on the final tree: `apple/macOS/test.py SidebarTests NewSessionTests` and `apple/iOS/test.py <simulator-id>` (one test). The user asked not to run the full Mac suite. Report their results, and take and read screenshots of the sidebar on Mac and iPhone with all three groups present, one group closed, and a child nested under its parent. This finding resolves on those results; no code change unless they fail.

## F4. A workspace heading's actions are passed beside its group key

Low · Construction · Fix · `apple/Sources/Ox/SidebarView.swift:114`

`workspaceGroup` takes `key: SidebarGroup` and `actions: Bool`, and the identifier is chosen from `actions`. Whether a heading has the compose button and menu is a fact of which group it is in, already carried by the key: `.workspace` has them, `.archivedWorkspace` does not. A caller can pass `.archivedWorkspace` with `actions: true`, a combination the design forbids.

### Evidence

`SidebarView.swift:24` and `:31` pass the two in matching pairs; nothing ties them.

### Action

Derive `actions` and the accessibility identifier from `key` inside `workspaceGroup` (or pass a two-case value naming the group the workspace sits in) and drop the `actions` parameter. The existing UI tests that find `workspace-<id>` and `new-session-<id>` cover it.

## F5. A running child of a parked parent is not under Active

Low · Requirements · Rejected · `apple/Sources/OxKit/Sidebar.swift:619`

Active filters top-level sessions by their own state, so a child still running under a parent that parked shows only under its workspace.

### Action

Rejected: the approved Session groups text says Active lists every top-level session that is not parked, and Session order puts children beneath their parent. The code matches it.

### Decision

After the row-tag fix below, the list's own Down arrow still stops at group heading rows, which cannot be selected. The user chose to ship with that and track it as a `bug` issue, so the action is `Record`: #357, "Arrow keys stop at group headings in the Mac sidebar".

## F6. Architecture says Previous and Next list a session once

Low · Documentation · Fix · `docs/architecture.md:565`

The rewritten "Sidebar and transcript" says `sidebarOrder` lists the shown sessions and lists "a session listed twice once". After F1's fix, `sidebarOrder` returns `SidebarRow`s, one for each shown row, a session's two rows included, and Previous and Next step through both. The paragraph also leaves out the state F1's fix adds: `Store` keeps the group of the row the user chose, and `selectedRow` derives the highlighted row from it.

### Evidence

`apple/Sources/OxKit/Sidebar.swift` `sidebarOrder` returns `[SidebarRow]` with no deduplication; `StoreTests.aSessionShownTwiceIsSelectedInTheRowTheUserChose` expects Next to step "through the second copy too".

### Action

Replace that sentence: `sidebarOrder` lists the shown rows from top to bottom for Previous and Next Session, skipping closed groups, and `Store` keeps the group of the row the user chose, from which `selectedRow` picks the one row the sidebar highlights. No test.

## Checks run

- Read the diff, the approved requirement text, and the open `bug` issues; none covers the sidebar.
- `apple/macOS/test.py ProbeArrowTests`: a one-test probe for F1, run after the parent's focused Mac run exited; output above. Earlier attempts overlapped that run, which launches the same app, and lost Ox.app; they are not evidence. The probe file is deleted.
- No other suites run: the brief reports `make mac-test` passing and `make ios` building.

## Verification 1

Checked the working tree after the fixes (`Sidebar.swift`, `Store.swift`, `SidebarView.swift`, `docs/architecture.md`, the OxKit tests). `make mac-test`: 224 tests in 17 suites passed. No UI tests or probes run, at the parent's request; F3 rests on the parent's reported runs.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | Each row is tagged `SidebarRow(group, session)` on Mac and iPhone (`NavigationLink(value: row)`), so one row highlights; `Store.select(row:)` and `selectedRow` keep and derive it; `sidebarOrder` returns rows. `aSessionShownTwiceIsSelectedInTheRowTheUserChose`, `nextAndPreviousSessionStopAtTheEndsAndSkipClosedGroups`, and `orderListsTheShownRowsAndSkipsClosedGroups` pass. The remaining stop at heading rows is recorded as #357, by the user's decision. |
| F2 | Resolved | `docs/architecture.md` "Sidebar and transcript" names `sessionGroups` and `Store.collapsed`, with no older group or `openOlder`; one sentence is wrong, F6. |
| F3 | Open     | Reported: Mac `SidebarTests` and the two `NewSessionTests` workspace tests passed, and a Mac screenshot was read. The iPhone UI test on the final tree is still running; this resolves when it passes. |
| F4 | Resolved | `workspaceGroup(_:key:)` derives `archived` from `key`; the `actions` parameter is gone. |

New finding: F6.

The uncommitted `AGENTS.md` edit (Mac UI test rules) is workflow work outside this change; it lands on `main` on its own, not in this pull request.

## Verification 2

Checked the working tree after the F6 edit. Nothing run, at the parent's request; the parent reports `make mac-test` (224 tests) and `PhoneUITests.testOpenSessionsAndComposeWithReturn` passing on the final tree, and the only later edits are to `AGENTS.md` and `.claude/skills/ox-dev-review/SKILL.md`, which no check observes.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F3 | Resolved | Mac `SidebarTests` and the `NewSessionTests` workspace tests, the iPhone UI test, and a Mac screenshot, as reported. |
| F6 | Resolved | `docs/architecture.md` "Sidebar and transcript" says `sidebarOrder` lists the shown rows and that `Store` keeps the chosen row's group, from which `selectedRow` picks the highlighted row. |

No new findings. The `AGENTS.md` and skill edits are workflow work for `main`, outside this pull request.

## Verdict

Ready to commit.
