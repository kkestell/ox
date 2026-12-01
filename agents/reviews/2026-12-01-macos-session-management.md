# Review: create sessions and manage workspaces and sessions in Ox.app

## Scope and coverage

Reviewed the uncommitted changes on `macos-session-management` against base `c3ce378` (`git merge-base origin/main HEAD`, also `HEAD`), with the plan `agents/plans/2026-12-01-macos-session-management.md`. The tree holds the server's `workspace/get`, the OxKit and SwiftUI changes, their tests, and the edits to `docs/` and `AGENTS.md`. The requirements diff matches the plan's Requirement changes word for word.

The implementer's departures from the plan, judged:

- **The sheet closes when a reconnect's listing no longer has its workspace.** Accepted. It is the `workspace/removed` rule applied to a removal missed while the link was down; without it the sheet would keep a workspace `oxd` no longer has. Untested (F3).
- **A refused `workspace/get` counts as "not a repository".** Accepted. The only refusal normal use reaches is `workspace not found` for a workspace removed meanwhile, whose `workspace/removed` event closes the sheet first; leaving the probe unknown would hold Create disabled with nothing to retry it. Untested (F3).
- **Pin and Unpin show dimmed for child sessions instead of being left out.** Fix in the context menu (F2); correct in the Session menu.
- **New Session is unavailable while the sheet is open, and Add Workspace while another add is in flight.** Accepted. One sheet exists at a time, and `.addWorkspace` has no target for `busy` to check.
- **The model pop-up's sections are titled by harness ID.** Not a departure: the plan says "a section per harness, by harness ID".

Gaps:

- The by-hand pass in Ox.app could not run: this session's process has no Accessibility access (`osascript is not allowed assistive access`), so it cannot open menus, the sheet, or the folder panel, or press keys in the app. `--snapshot` confirmed the window renders against `make dev`'s `oxd` with the toolbar's New Session button and the sidebar's Add Workspace button. Still to check by hand:
  - New Session from the toolbar, File ▸ New Session… (⌘N), and a workspace header's menu; the sheet's fields, the Model pop-up's sections, Effort dimmed with fewer than two levels.
  - Create in a repository with the worktree on and off, and in a folder outside one (no Worktree toggle); Return creates and Shift+Return starts a line; a refusal shows its error in the sheet with the text kept.
  - File ▸ Add Workspace… and the sidebar's `+` open the folder panel and add the folder.
  - Remove Workspace… with its dialog; Show Archived Sessions with its checkmark and archived rows marked.
  - Each session action from the context menu and the Session menu: Pin, Unpin, Archive (⌃⌘A), Unarchive, Delete… with its dialog.
  - The Unarchive button in place of the composer for a selected archived session.
  - The alert after `oxd` refuses an action, such as deleting a session whose worktree has uncommitted changes.
- Open `bug` issues: #289 and #260 cover the two-request creation, which the plan keeps; this change resolves none. #259 records two web defects in saved sidebar drafts, a requirement this change removes; when the pull request merges, the top-level agent closes #259, noting that its requirement was removed and its creation half is #289.
- `workspace/get` was probed live against `make dev`'s `oxd`: `true` for a repository without a commit, `false` for a plain folder, `workspace not found` for an unknown ID.

## Summary

| ID | Severity | Category | Action | Status | Title                                                        |
| -- | -------- | -------- | ------ | ------ | ------------------------------------------------------------ |
| F1 | Medium   | Correctness | Fix | Resolved   | ⌘⌫ in the composer opens Delete instead of editing the text   |
| F2 | Low      | Intent   | Fix    | Resolved   | A child session's context menu shows a dimmed Pin             |
| F3 | Low      | Testing  | Fix    | Resolved   | Two accepted departures have no test                          |

## F1. ⌘⌫ in the composer opens Delete instead of editing the text

Medium · Correctness · Fix · `macos/Sources/Ox/SidebarView.swift:94`

`SessionActions` gives Delete… the key equivalent ⌘⌫, and the Session menu shows it for the selection. A menu's key equivalent is matched before the focused text view sees the key, so ⌘⌫ never reaches the composer, which has focus whenever a session is open, or the sheet's prompt editor. A user who presses ⌘⌫ to delete to the start of the line gets the "Delete “…”?" dialog for the selected session instead, and the text stays. The same happens in the new-session sheet, against whatever session is selected behind it. ⌘⌫ is a standard text-editing command, and the composer is where the user types most.

Whether Return then chooses Delete in that dialog was not confirmed; if it does, the slip deletes the session and its history.

### Evidence

A standalone SwiftUI probe with a `CommandMenu` button carrying `.keyboardShortcut(.delete, modifiers: .command)` and a focused `TextEditor` holding "hello world", the caret at the end, received a real ⌘⌫ event (`CGEvent` virtual key 51 with Command, dispatched through `NSApp.sendEvent`). The menu action fired and the text stayed "hello world". A control run with no text view focused fired the menu too.

### Action

Remove the ⌘⌫ key equivalent from Delete…; the item stays in both menus, dimmed by `canDestroy`, and still asks first. Update the plan's macOS-pattern bullet only if the plan is kept as a record; no requirement names the shortcut. The SwiftUI layer has no unit tests; check by hand that ⌘⌫ in the composer deletes to the start of the line.

## F2. A child session's context menu shows a dimmed Pin

Low · Intent · Fix · `macos/Sources/Ox/SidebarView.swift:76`

The plan's session context menu has "Pin or Unpin (top-level only)", as the web client's `sessionItems` leaves Pin out for a child. `SessionActions` shows Pin in a child's context menu, dimmed by `canPin`. A context menu lists what applies to the item clicked (Mail, Finder), and a child can never be pinned, so the dimmed item is noise. In the Session menu, a dimmed Pin for a child is right: menu bar items stay in place and dim.

### Evidence

`SessionActions` renders Pin or Unpin for any session, and `canPin` returns false when `parentID != nil` (`Store.swift`, `canPin`). The context menu in `SidebarView` uses the same `SessionActions`.

### Action

Leave Pin and Unpin out of a child session's context menu, for example with a parameter on `SessionActions` that the context menu sets, and keep them dimmed in the Session menu. No unit test: the SwiftUI layer has none, and `canPin` already has `pinningAndDeletingFollowTheFamily`.

## F3. Two accepted departures have no test

Low · Testing · Fix · `macos/Tests/OxKitTests/StoreTests.swift`

Two behaviors the implementation added beyond the plan have no test: the sheet closes when a new connection's listing no longer has its workspace, and a refused `workspace/get` makes the repository `.known(false)`, so Create becomes available without the Worktree toggle.

### Evidence

`grep` over `StoreTests.swift` finds no listing without the sheet's workspace and no error reply to a probe; every probe reply in the tests carries `repository`.

### Action

Add both to `StoreTests` in the `Harness`/`Peer` setup: `removingTheSheetsWorkspaceClosesIt` can take a second case in which the link drops and the next `workspace/list` omits the workspace; and a probe answered with an error leaves the sheet with `repository == .known(false)` and `canCreate` true once text is typed, alongside `outsideARepositoryNoWorktreeIsOfferedOrSent`.

## Checks run

- `macos/test.sh` (`make mac-test`): 143 tests in 10 suites passed.
- `go test -race -run 'TestWorktreeSession|TestWorktreeCreationFails' ./internal/server/`: passed.
- `make test` (lint, Go with the race detector, and the Node suites): passed.
- Live probe of `workspace/get` against `make dev`'s `oxd`: as expected.
- `macos/build.sh` and `Ox --snapshot` against `make dev`: the window renders.
- By-hand pass in Ox.app: blocked, as Gaps says.

## Verification 1

Checked the working tree after the fixes, on base `c3ce378`. Since the review, only `macos/Sources/Ox/SidebarView.swift` and `macos/Tests/OxKitTests/StoreTests.swift` changed. `macos/test.sh` passed: 145 tests in 10 suites. `make test` was not re-run, as no Go or web code changed; `macos/build.sh` built the app with the fix.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | Delete… in `SessionActions` has no key equivalent; no `.delete` shortcut remains in `macos/Sources`. No menu item claims ⌘⌫, so the key goes to the focused editor. It still needs the by-hand check in Ox.app listed in Gaps. |
| F2 | Resolved | `SessionActions(inContextMenu: true)` leaves out Pin and Unpin for a session with a parent; the Session menu still shows them dimmed by `canPin`. |
| F3 | Resolved | `aListingWithoutTheSheetsWorkspaceClosesIt` and `aRefusedProbeLeavesTheSheetWithoutAWorktree` pass and check the two behaviors. |

No new findings. The plan's macOS-pattern bullet still names Delete… ⌘⌫. The plan is a record of what was planned, so it stays unchanged.

## Verdict

Ready to commit. F1, F2, and F3 are resolved. The by-hand pass in Ox.app listed in Gaps is still needed, because Accessibility access blocked it here.
