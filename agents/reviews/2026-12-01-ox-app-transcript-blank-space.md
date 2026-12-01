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

## Verdict

`Ready to commit`. F1 is resolved.
