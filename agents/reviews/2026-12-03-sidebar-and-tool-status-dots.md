# Sidebar and tool status dots

## Scope and coverage

Uncommitted changes to `apple/Sources/Ox/SidebarView.swift` and
`apple/Sources/Ox/TranscriptView.swift` on branch `sidebar-and-tool-status-dots`,
base `155db97`. No plan: the user directed the change interactively and approved
the result on screen. Checked against `AGENTS.md` and the requirements Session
order, Older sessions, Session status, Pinning sessions, Collapsing child
sessions, Menus, and Tool calls.

The change is view-only. `Store.collapsed`, `Store.openOlder`, and
`sidebarOrder` are untouched, and the Mac's flat rows render sessions in the
same order `sidebarOrder` lists them, so selection and keyboard navigation
between sessions keep their order.

Gaps:

- The Mac outline no longer comes from `DisclosureGroup`, so any arrow-key
  collapse and expand the native outline gave is gone; there was no Ox code for
  it and no requirement names it. Not checked live, since `make dev` was out of
  bounds for this review.
- Contrast of the dark green and 45% gray outlines in dark appearance was not
  checked; the user approved the look on screen.

## Summary

| ID | Severity | Category     | Action   | Status | Title                                                 |
| -- | -------- | ------------ | -------- | ------ | ----------------------------------------------------- |
| F1 | Low      | Construction | Fix      | Resolved | The status dot is drawn in two places               |
| F2 | Low      | Requirements | Rejected | —      | Some states differ only by red, green, or orange hue  |

## F1. The status dot is drawn in two places

Low · Construction · Fix · `apple/Sources/Ox/TranscriptView.swift:625`

`SessionRow.statusDot` (`SidebarView.swift:390-406`) and `ToolStatusIcon`
(`TranscriptView.swift:614-629`) each build the same dot: `circle.fill` or
`circle` at 7pt semibold in a color. `ToolStatusIcon`'s comment says it draws
the dot "as the sidebar shows a session's", so the two are meant to match, but
nothing keeps them matched: a change to the dot's size or weight in one leaves
the other behind.

### Evidence

Read from the source: both views repeat the symbol names, size, and weight
literally.

### Action

Add one `StatusDot` view taking `filled` and `color`, and have
`SessionRow.statusDot` and `ToolStatusIcon` each map their state to it, so each
keeps only its own state-to-color table. Drop "as the sidebar shows a
session's" from `ToolStatusIcon`'s comment once the shared view states it. No
test: Ox has no view-test layer, and the look is checked on screen.

## F2. Some states differ only by red, green, or orange hue

Low · Requirements · Rejected · `apple/Sources/Ox/SidebarView.swift:396`

Running (green), waiting (orange), and idle (gray) sessions are all filled dots
of one size, as are running (green) and failed (red) tool calls. A person with
red-green color blindness could not tell those apart, which Session status and
Tool calls require.

### Action

Rejected: the colors are a product choice the user made and approved on screen
for their own use, and VoiceOver still reads each state by name.

## Checks run

- No checks run by this review. The parent session reports running
  `make mac-test` and `make ios` itself; their results are not in this review.
  `make mac-test` cannot observe the change, which touches no `OxKit` code.
  `make ios` builds the iPhone side of `SessionRow`, `SessionRows`, and
  `ToolStatusIcon`, which the change alters.
- The look at Ox.app was the user's own, on screen; no screenshot was read for
  this review.

## Verification 1

Working tree on base `155db97`, with the F1 fix uncommitted. No checks run by
this review; the parent session reruns `make mac-test` and `make ios` after the
edit.

| ID | Status   | Evidence                                                                                                                                                                                                           |
| -- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 | Resolved | `StatusDot` (`SidebarView.swift:356`), outside any platform condition, is the one place that draws the dot; `SessionRow.statusDot` (`:403`) and `ToolStatusIcon` (`TranscriptView.swift:615`) only map state to it |

No new findings: the fix changes no colors, fill, or layout, and
`ToolStatusIcon` keeps its hidden-symbol alignment and spoken label.

## Verdict

`Ready to commit`, once the parent's `make ios` run passes.
