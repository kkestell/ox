# Sidebar headers, flat child rows, and message bubbles

## Scope and coverage

Uncommitted changes on `sidebar-and-message-bubbles` against base `a3d05d4`:
`apple/Sources/Ox/{SidebarView,TranscriptView,ImageViews}.swift`,
`apple/Sources/OxKit/{Wire,Transcript}.swift`, and
`apple/Tests/OxKitTests/WireTests.swift`. No plan; reviewed against the intent
the parent session gave (hover + on Mac workspace headers, flat child rows with a
chevron toggle, trailing input bubbles at 75% width in regular size class,
send_message calls as "To …" bubbles, "From …" headers and accent tint for
inter-session bubbles) and against `docs/functional-requirements.md`.

Gaps:

- The user checked the sidebar and bubble interactions by hand on the running
  app, so this review did not probe them further.

## Summary

| ID | Severity | Category     | Action   | Status | Title                                             |
| -- | -------- | ------------ | -------- | ------ | ------------------------------------------------- |
| F1 | Medium   | Requirements | Fix      | Resolved | A failed or stopped send shows as a sent message  |
| F2 | Low      | Construction | Fix      | Resolved | `Tool` holds shell and message as two optionals   |
| F3 | Low      | Intent       | Rejected | —      | Arrow keys no longer hide or show child sessions  |

## F1. A failed or stopped send shows as a sent message

Medium · Requirements · Fix · `apple/Sources/Ox/TranscriptView.swift:452`

The requirement **Messages sent** says a send that fails or is stopped shows
as a tool call that says which. `RowView` picks the bubble whenever
`tool.message` is set, whatever the outcome, so a well-formed send that fails
(for example, to a session that has since been deleted or is refused) or is
stopped while it waits on the user's approval shows as a "To …" bubble with a
small red or stop icon beside the header. It reads as delivered. `gap` makes the
same choice from `tool.message` alone, so the two decide the rule separately.

### Evidence

From the source: `RowView` (`TranscriptView.swift:452`) and `gap`
(`TranscriptView.swift:382`) branch on `tool.message` only, and
`SentMessageView` shows `.failed` and `.stopped` as icons inside the bubble. In
the dev app, a send whose input was malformed (no `text`) shows as a tool row
only because `toolMessage` returns nil for it; a failure with valid input takes
the bubble path.

### Action

Decide the rule once in OxKit: a `Tool` property (for example `sentMessage`)
that returns the message only while the outcome is `running` or `done`, and use
it in both `RowView` and `gap`. A failed or stopped send then falls through to
`ToolView`. Keep an OxKit test in `TranscriptTests`: a send_message `toolUse`
followed by an error `toolResult`, and one stopped by the turn's end, has no
sent message; one followed by a successful result keeps it.

## F2. `Tool` holds shell and message as two optionals

Low · Construction · Fix · `apple/Sources/OxKit/Transcript.swift:33`

`Tool.shell` and the new `Tool.message` are optionals side by side, and
`Update.toolUse` carries `command` and `message` the same way, so the types
allow a call that is both a shell call and a message, which no tool is. Every
reader picks an order to check them in. The comment above `shell` ("Other
calls keep neither input nor result text") is now false: a send_message call
keeps its text.

### Evidence

`Transcript.swift:33-37`, `Wire.swift:293`, `Wire.swift:928-929`.

### Action

Replace the two optionals with one enum of what the row carries beyond its
label, such as `case shell(Shell)`, `case message(Message)`, `case other`, in
`Tool` and in `Update.toolUse`, and fix the comment. The existing
`WireTests` cases for shell commands and sent messages carry the test.

## F3. Arrow keys no longer hide or show child sessions

Low · Intent · Rejected · `apple/Sources/Ox/SidebarView.swift:218`

Replacing the disclosure outline with flat rows drops the Mac outline's
Left/Right arrow keys for collapsing a parent.

### Action

Rejected: **Collapsing child sessions** is met by the chevron, the user chose
flat rows over the outline after seeing the outline's leftover indent, and no
requirement names the arrow keys.

## Checks run

- `make mac-test`: 214 tests passed.
- `make ios`: build succeeded.
- `apple/iOS/test.py 376430E0-3B9E-4594-A3FC-918B17992E32`: passed.
- A look at Ox.app on the Mac (dev app in this worktree): received messages
  trail with "From …" headers and tint, sent messages lead with "To …"
  headers, and the parent row shows its chevron after the title.

## Verification 1

Working tree on base `a3d05d4` after the fixes. `swift test` (OxKit): 215
tests passed. `make ios` and the iPhone UI tests were run by the implementing
session on this tree, so this round did not run them.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | `Tool.sentMessage` (`Transcript.swift`) returns the message only while the call runs or after it succeeds. `RowView` and `gap` both use it, so a failed or stopped send renders as a tool call. `TranscriptTests.onlyASendThatRunsOrSucceedsShowsAsAMessage` covers success, failure, running, and stopped by parking, and passes. |
| F2 | Resolved | `Tool.Detail` (`.shell`, `.message`, `.none`) replaces the two optionals in `Tool` and `Update.toolUse`. `Tool.shell` is derived from it, and the comment now describes `Detail`. The `WireTests` shell and message cases and `shellCallsKeepTheirCommandAndOutput` pass. |

No new findings.

## Verdict

Ready to commit, once the implementing session's `make ios` and iPhone UI
test runs pass.
