# Opening a disclosure holds the transcript still in Ox.app

## Goal

In Ox.app, expanding the "Working…" group at the bottom of a transcript
sometimes leaves the view scrolled past the last row, with blank space where the
transcript should be. Scrolling up eventually snaps it back.

This plan fixes the most likely cause. The persistent blank did not reproduce.
The probe was a copy of Ox.app that expanded the last group programmatically
and logged every scroll geometry change, run against the longest real sessions:
idle and running groups, groups up to 27,000 points tall, synthetic live
updates every 5 to 300 ms, and after resizing the window or scrolling top,
middle, and bottom. It did reproduce the mechanism, as a transient. The lazy
stack reports a content height that is partly estimated and swings when rows
are measured: 21,537 → 7,601 points at load, 8,808 → 8,491 right after a jump
to the bottom. `scrollTo(edge: .bottom)` lands at the estimated end, up to 415
points past the real one after a jump and 2,081 at load, and the view comes back
only when a later geometry change reports the shrink. The user's blank screen
is that overshoot with no later correction. SwiftUI corrects it once rows come
into view, which is the "snap" on scrolling up.

Expanding triggers it because the follow rule treats the group's growth as new
output and jumps to the new bottom: a long programmatic scroll right after a
large layout change. When the change is done, opening a disclosure (a work
group or a Reasoning row) leaves the view where it is. Its header stays under
the pointer and its content opens below. The view is then scrolled up from its
bottom, so it holds still while output arrives and offers the jump-to-bottom
button, as **Following output** and **Jump to bottom** describe.

## Related code

- `macos/Sources/Ox/TranscriptView.swift:73-148`: `TranscriptView`. The
  `onScrollGeometryChange` action follows whenever the height changed and the
  visible bottom was at the old content bottom. That rule can't tell output from
  an expansion. `atBottom` drives the jump button.
- `macos/Sources/Ox/TranscriptView.swift:80-92`: the `expanded` set of group
  ids, held in `TranscriptView` because `LazyVStack` recycles row views.
- `macos/Sources/Ox/TranscriptView.swift:193-198`: the Reasoning row, a
  `DisclosureGroup` with its own expansion state. Reasoning always opens a
  work group (`Transcript.apply`, `.reasoningDelta`), so a Reasoning row shows
  only inside an expanded `WorkView`.
- `macos/Sources/Ox/TranscriptView.swift:213-250`: `WorkView`, whose header
  button toggles its binding and whose expanded items render through `RowView`.
- `agents/reviews/2026-11-30-native.md` F1: why the rule compares the old and
  new geometry instead of trusting a stored flag. The new rule keeps that.

## Decisions

- **The rule lives in OxKit.** A `Follow` value in
  `macos/Sources/OxKit/Follow.swift` holds `following` and decides from each
  geometry change whether to scroll to the bottom. `TranscriptView` keeps one
  as `@State` in place of `atBottom`, calls it from `onScrollGeometryChange`,
  and calls `opened()` when the user opens a disclosure. Moving it puts the
  rule where `macos/test.sh` can test it. The view can't be tested with the
  Command Line Tools.

  ```swift
  // Follow decides whether the transcript keeps to its bottom. It follows from
  // load, and stops when the user scrolls up from the bottom or opens a
  // disclosure. It follows again once the view is at its bottom.
  public struct Follow: Sendable, Equatable {
      public struct Extent: Sendable, Equatable {
          public var visibleMaxY: Double
          public var height: Double
      }
      public private(set) var following = true
      // changed returns whether the view scrolls to its bottom.
      public mutating func changed(from old: Extent, to new: Extent) -> Bool
      // opened stops following, so the disclosure's growth holds still.
      public mutating func opened()
  }
  ```

  `changed` returns true when `following`, the height changed, and
  `new.visibleMaxY >= old.height - 8`. Otherwise it sets
  `following = new.visibleMaxY >= new.height - 8` and returns false. With
  `following` true this is today's rule. `opened()` makes the expansion's own
  growth take the second branch, and the view lands not at its bottom.
- **Requirements.** **Following output**: output still follows at the bottom
  through `changed`. A scroll up in the same update as output still stops
  following, since the new visible bottom fails the comparison. **Jump to
  bottom**: the button shows while `!following`. Its `scrollTo(edge: .bottom)`
  produces a change with an unchanged height at the bottom, which sets
  `following` again. **Working** and **Reasoning**: unchanged, except that
  opening one no longer moves the view. The rest of a page request's lifecycle
  doesn't apply. This is view state, and it resets with the view, which
  `.id(id)` recreates per session.
- **Construction.** "The view follows only when it was at its bottom" holds
  because `changed` checks the geometry on every change. A stale `following`
  can't cause a scroll after the user has moved away. Every expansion adds at
  least one row: a group always has an item, and Reasoning always has text. So
  `opened()` is always followed by a growth that resolves `following` from
  the geometry.
- **Ownership.** `Follow` replaces `atBottom` as `TranscriptView` `@State`.
  The user-visible behavior that needs it: opening a disclosure doesn't jump.
  Geometry callbacks and button actions both run on the main actor, so they
  can't interleave. The action that opens a disclosure calls `opened()` in
  the same transaction as the expansion, so the next layout's geometry change
  carries the growth. It ends with the view.
- **Reasoning expansion moves into `expanded`.** The Reasoning
  `DisclosureGroup` takes `isExpanded:` bound into `TranscriptView`'s
  `expanded` set, keyed by the reasoning row's id. Row ids are unique across a
  transcript, since groups and items share `Transcript`'s counter. That gives
  its opening the same `opened()` call, and it survives row recycling as the
  group's expansion already does. One helper in `TranscriptView`,
  `expansion(of id: Int) -> Binding<Bool>`, builds the binding for both. Its
  setter inserts the id and calls `follow.opened()` on open, and removes the
  id on close. `WorkView` takes that helper in place of its `expanded`
  binding and passes the binding for each reasoning item to `RowView`.
  `RowView` gains `expanded: Binding<Bool>?`, used only by `.reasoning`. Its
  `Equatable` compares `row`, `gap`, and `expanded?.wrappedValue`, so
  `.equatable()` still re-renders on a toggle.

## Check your assumptions

1. **Expanding a running group at the bottom keeps its header in place.**
   - **Plan:** Clicking "Working for 2m" opens the group's items below the
     header, and the view stays put. The latest items may be off-screen below,
     and the jump-to-bottom button appears. Live output doesn't pull the view
     down until the user returns to the bottom. This is how disclosures behave
     everywhere on macOS, the header stays under the pointer for a second click
     that collapses it, and it removes the long automatic scroll behind the
     blank screen.
   - **Alternative:** Keep jumping to the end of the expanded group and keep
     following live output. That keeps the user watching the newest activity
     without a second click. But the jump is what lands past the end, and
     keeping it needs a different fix, which no probe here can show working.

## Test plan

- `Follow`, OxKit, new `macos/Tests/OxKitTests/FollowTests.swift`. No
  existing test reaches the rule, which moves out of the view in this change.
  Cases:
  - Growth while following at the bottom scrolls, and stays following.
  - Growth in the same change as a scroll up doesn't scroll, and stops
    following.
  - A shrink at the bottom while following scrolls. This is load-time pinning
    while rows are measured.
  - `opened()` at the bottom, then growth: no scroll, not following. A later
    change at the bottom with an unchanged height (the jump button) follows
    again.
  - Not following, with growth below: no scroll.
- By hand in `make dev` with Ox.app built by `macos/build.sh`, on a session with
  a long transcript and a running turn. Expand the Working group at the bottom:
  the header stays, the items open below, and the jump button shows. Click it:
  the view goes to the bottom and follows output again. Expand a Reasoning row
  inside the expanded group at the bottom: same. Scroll away and back: the
  Reasoning row keeps its expansion.

## Implementation plan

1. Create `macos/Sources/OxKit/Follow.swift` with `Follow` as in Decisions,
   and `macos/Tests/OxKitTests/FollowTests.swift` with the cases above. Run
   `macos/test.sh`.
2. In `macos/Sources/Ox/TranscriptView.swift`, replace `atBottom` and the
   private `Extent` with `@State private var follow = Follow()`. The geometry
   closure returns `Follow.Extent(visibleMaxY:height:)` as `Double`s. The
   action scrolls to the bottom when `follow.changed(from:to:)` returns true.
   The overlay shows while `!follow.following`. Update the comment over the
   action, and `TranscriptView`'s doc comment: at its bottom it follows new
   output; opening a disclosure or scrolling up holds it still.
3. Add `expansion(of:)`, pass it to `WorkView`, and bind the Reasoning
   `DisclosureGroup` through `RowView.expanded`. Update the `expanded`
   comment to cover reasoning rows.
4. Build with `macos/build.sh` and run the hand check.

## Requirement changes

None.

## Documentation updates

- `docs/architecture.md`, "macOS app": add the transcript's follow rule to the
  list of what `OxKit` holds.
- `AGENTS.md` source map: add `Follow.swift` under `OxKit` ("when the
  transcript keeps to its bottom"). This is workflow work that goes straight
  to `main`.
