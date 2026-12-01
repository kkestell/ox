# Opening a disclosure holds the transcript still in Ox.app

## Scope and coverage

Uncommitted changes on `ox-app-transcript-blank-space` over base `993875c`:
`macos/Sources/OxKit/Follow.swift`, `macos/Tests/OxKitTests/FollowTests.swift`,
`macos/Sources/Ox/TranscriptView.swift`, `docs/architecture.md`, and the
`AGENTS.md` source map. Checked against
`agents/plans/2026-12-01-ox-app-transcript-blank-space.md`, which changes no
requirement. No open `bug` issue covers Ox.app's transcript.

The hand check was run as a probe: a temporary build of Ox.app that opens the
last work group three seconds after load, logs every scroll geometry change and
`follow.following`, then presses jump to bottom. It ran against the main `oxd`
(the worktree's `make dev` state holds one session with no work groups) on
three transcripts: a running group of 14 items, an ended group of 33 items at
the bottom of a 14,000-point transcript, and an ended group of one item. The
probe was reverted and Ox.app rebuilt from the reviewed tree.

Gaps:

- Live output arriving while the opened group holds still was not observed. No
  output arrived during the probe window.
- Opening a Reasoning row, and a Reasoning row keeping its expansion after
  scrolling away and back, were checked from the source only.
- The probe read geometry, not pixels. The original blank screen was never
  reproducible, so no check can show it gone.

## Summary

| ID | Severity | Category     | Action | Status | Title                                                           |
| -- | -------- | ------------ | ------ | ------ | --------------------------------------------------------------- |
| F1 | Low      | Construction | Fix    | Resolved | Opening a one-item running group shows a dead jump-to-bottom button |
| F2 | Low      | Correctness  | Fix    | Resolved | `RowView`'s equality cannot see a Reasoning row toggle             |

## F1. Opening a one-item running group shows a dead jump-to-bottom button

Low · Construction · Fix · `macos/Sources/OxKit/Follow.swift:33`

`opened()` sets `following = false` and relies on the expansion's growth to
correct it from the geometry. The plan's Construction claim that every
expansion adds a row is false for a running group with one item. Collapsed, it
shows that item through `Latest`; expanded, it shows the same item through
`RowView` with a gap of 0. A tool call renders as the same `ToolView` either
way, so the height does not change and no geometry change follows.

The user opens "Working for 3s" early in a turn while at the bottom. Nothing
moves, but the jump-to-bottom button appears. Clicking it does nothing: the view
is already at its bottom, so `scrollTo` produces no geometry change and
`following` stays false. The button stays until new output grows the content.

### Evidence

From the source: `WorkView` (`TranscriptView.swift:247-257`) renders
`Latest(row:)` collapsed and `RowView(row:, gap: gap(above:, after: nil))`
expanded; `gap` returns 0 for a first row, and both forms of `.tool` are
`ToolView(tool:)`. `onScrollGeometryChange` calls its action only when the
`Extent` changes. The probe shows the mechanism on a nearby case: an ended
one-item group grew only 52 points, and `following` came back true from the
geometry; with no growth at all, nothing sets it back.

### Action

Make the hold a state that waits for the growth instead of a claim about the
geometry. Give `Follow` one state of three: following, opening (at the bottom,
and the next height change holds still), and away. `opened()` moves following to
opening and leaves away as it is. In `changed`, a height change in opening
returns false and takes the state from the new geometry; every other path is
today's rule. The button shows only while away. With no growth, the view stays
at the bottom with no button, and the next output holds still, as opening a
disclosure should.

Test in `FollowTests`: `opened()` at the bottom with no change leaves the view
not away; the next growth below does not scroll and leaves it away. Keep
`openingHoldsStillUntilTheBottom` for the growing case.

## F2. `RowView`'s equality cannot see a Reasoning row toggle

Low · Correctness · Fix · `macos/Sources/Ox/TranscriptView.swift:174`

Raised by Coral on #294, at `0dd3a2f`. `RowView` held its expansion as a
`Binding<Bool>`, and `==` compared `expanded.wrappedValue` on the old and new
views. Both bindings read the same `@State` set, so by the time SwiftUI
compares them both return the value after the toggle, and `==` reports them
equal. `.equatable()` then has no input that changes when a Reasoning row
opens, so the row's re-render depends on SwiftUI tracking the binding inside
`DisclosureGroup`, which the comparison was meant to make unnecessary.

### Evidence

From the source: both `wrappedValue` reads go through
`expanded.contains(id)` on the same `TranscriptView` state. A Reasoning row
failing to open was not reproduced, so the cost is a re-render that rests on
SwiftUI internals rather than an observed failure.

### Action

`RowView` takes `expanded` as a `Bool` read from the set when the parent
renders, and a `setExpanded` action that `TranscriptView.setExpanded` handles,
so `==` compares the values before and after the toggle. `WorkView` takes the
set and the same action. No test layer reaches `.equatable()`: `macos/test.sh`
cannot run views. The probe that opens and closes a Reasoning row is its check.

## Checks run

- `macos/test.sh`: 150 tests in 11 suites passed, including `FollowTests`.
- `macos/build.sh`: built.
- Probe against three real transcripts, as Scope describes. Running group of 14
  items at the bottom: visible bottom unchanged at 622 while the content grew
  from 298 to 776 points, so the header stayed and `following` went false; jump
  landed at the bottom and `following` came back true. Ended group of 33 items:
  content grew from 2,919 to 4,195 points with the visible bottom unchanged;
  jump landed exactly at the bottom inset (4,251 over 4,195, the same 56-point
  inset as at load), with no overshoot.
- Still to check by hand: with a turn running, open the Working group at the
  bottom and watch new output arrive without pulling the view down; open a
  Reasoning row in it; scroll away and back and see the Reasoning row still
  open.
- `make test`, `make e2e`, `make live`: skipped, as they cannot observe Ox.app.

The `AGENTS.md` source map edit is workflow work, which the plan says lands on
`main` by itself rather than in this change's pull request.

## Verification 1

Uncommitted tree on base `993875c`, after the fix for F1. `macos/test.sh`: 152
tests in 11 suites passed. `macos/build.sh`: built.

| ID | Status   | Evidence                                                                                                                                                                                                                                  |
| -- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `Follow.State` is following, opening, or away; `opened()` moves only following to opening, and the button shows only while away. `openingWithoutGrowthHoldsTheNextGrowth` and `openingWhileAwayStaysAway` cover it, with the growing case kept. |

No new findings. The hand checks listed under Checks run remain for the user.

## Verification 2

Commit `0dd3a2f` plus the uncommitted `RowView` change in
`macos/Sources/Ox/TranscriptView.swift`. `macos/test.sh`: 152 tests in 11
suites passed. `macos/build.sh`: built. The probe from Scope, extended to open
and close a Reasoning row, ran on the reviewed tree and was reverted. In the
ended 33-item group, opening Reasoning row 404 grew the content from 4,195 to
4,227 points and closing it returned it to 4,195, so a toggle re-renders the
row. Opening the group held its header still (visible bottom unchanged at
2,975 while the content grew to 4,195), and jump returned to the bottom and
following.

| ID | Status   | Evidence                                                                                                                       |
| -- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| F1 | Resolved | Unchanged since Verification 1.                                                                                                |
| F2 | Resolved | `RowView.expanded` is a `Bool` and `==` compares it; the probe shows a Reasoning row opening and closing through `setExpanded`. |

No new findings. Still to check by hand: live output arriving while an opened
group holds still, and a Reasoning row keeping its expansion after scrolling
away and back.

## Verdict

`Ready to commit`. F1 and F2 are resolved.
