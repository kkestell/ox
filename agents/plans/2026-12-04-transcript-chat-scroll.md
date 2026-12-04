# Keep the transcript at its bottom with SwiftUI's own scroll anchors

## Goal

On iPhone, the transcript often opens resting past its end, with empty space
above the composer and no Scroll to Bottom button. The transcript is a
`LazyVStack`, which estimates the heights of rows it has not laid out.
`Follow` keeps the view at its bottom by scrolling to a marker placed after
the last row. The marker's position comes from those estimates. When rows
measure shorter after that scroll, the view is left past the end and nothing
moves it back. Earlier fixes each patched one sequence of events.

After the change, the transcript keeps to its bottom the way SwiftUI chat
views do, through SwiftUI's own scroll anchors:

- `.scrollPosition($position, anchor: .bottom)` binds the scroll position.
- `.defaultScrollAnchor(.bottom, for: .initialOffset)` opens the view at its
  bottom.
- `.defaultScrollAnchor(follow.holdsBottom ? .bottom : nil, for: .sizeChanges)`
  keeps the bottom in place through size changes, but only while following.
- `position.scrollTo(edge: .bottom)` performs every return to the bottom.

SwiftUI resolves the bottom edge from its own layout. Ox no longer computes a
target, so no marker sits at an estimated place. `Follow` keeps only what the
anchors do not give: knowing when the user has scrolled away, the Scroll to
Bottom button, and holding still when a disclosure opens.

## Related code

- `apple/Sources/Ox/TranscriptView.swift:278-387`: `TranscriptView`.
  - The `LazyVStack` ends in the bottom marker, `Self.bottom`.
  - `onScrollGeometryChange` calls `Follow.changed` and scrolls to the marker.
  - `onScrollPhaseChange` calls `Follow.userScrolled`.
  - `onChange(of: acting)` calls `Follow.returned()`, from #363.
  - The jump button scrolls to the marker.
  - `setExpanded` calls `Follow.opened()`.
- `apple/Sources/OxKit/Follow.swift`: the follow rule. `Extent`, `changed`,
  `.opening`, and the `fits` case all exist to drive scrolls to the marker.
- `apple/Tests/OxKitTests/FollowTests.swift`: tests of that rule.
- `apple/macOS/Tests/TranscriptTests.swift`: these tests cover the transcript:
  - `testJumpsBackToTheBottom`
  - `testReasoningOpensOnAClick`
  - #363's `testKeepsItsPlaceAcrossAReconnect`,
    `testSendingReturnsToTheBottom`, and `testAnsweringReturnsToTheBottom`
- `apple/macOS/test.py:189-246`: `Script`, the stand-in model's replies,
  including "long" (80 lines) and "slow" (60 seconds of streaming).
- `apple/iOS/test.py` and `apple/iOS/Tests/PhoneUITests.swift`: the iPhone UI
  test. It runs a disposable oxd with Ur, no model endpoint, and one session
  that has no turns.

## Decisions

### The pattern, and the evidence for it

The pattern comes from two sources. The first is theswift.dev's "Let readers
pause auto-scrolling in SwiftUI chat". The second is Apple's forum thread
741406, where `scrollPosition(anchor: .bottom)` with `scrollTo(edge: .bottom)`
fixes a `LazyVStack` chat that opens blank at its bottom.

Throwaway probes on macOS 27.2 and the iOS 27.2 Simulator compared it with
Ox's current setup:

- **Synthetic list, both platforms:**
  - Opens at the newest row.
  - Stays at the newest row when every row measures shorter after load, when
    off-screen rows shrink, and while the newest row streams.
  - New output arriving while scrolled up holds still.
  - A disclosure opened at the bottom keeps its header in place
    (166 → 166). Today's setup moves it 150 points.
- **Real Ox on iPhone, through a proxy that adds 150 ms in each direction:**
  - A running session opens and stays at its newest row through 7 seconds of
    streaming.
  - Scrolled up, the view does not move through 3 more seconds of streaming.
  - Reasoning opened at the bottom keeps its header (604 → 604).
  - Turning to landscape and back keeps it at the newest row.
  - Throughout, the newest row's bottom stays 32 to 33 points above the
    editor.
- **Both system scroll edges stay:** the blur under the navigation bar or
  toolbar, and the fade under the composer, on both platforms.
- **The past-end opening:** on iPhone, the initial-offset anchor alone, with
  no `scrollTo(edge: .bottom)`, opened 52 points past the end. With the
  pattern, the same list opened at the newest row.

Two measurements limit what the evidence shows:

- Today's code did not show the past-end state in real Ox over the proxy.
  The newest row stayed 31 to 32 points above the editor.
- On the Mac, a row just above the visible area that grows while the view is
  scrolled up moves the visible rows. Today's code does the same. On iPhone
  the visible rows held still.

### Requirements

- **Following output** holds through the request lifecycle:
  - At the bottom, new output, a reload after a reconnect, a prompt being
    taken, and a queued prompt appearing change the content's size, and the
    size-change anchor keeps the bottom in view.
  - Scrolled up, the anchor is off. Content changes below the visible rows
    leave them where they are.
- **Jump to bottom:** the button and the user's own send or answer (#363)
  return the view through `scrollTo(edge: .bottom)`.
- **Reasoning:** opening a row turns the anchor off in the same update that
  expands it, so the row grows downward and its header stays in place.
- **One transcript:** unchanged.

### Construction

- **No scroll targets an estimated place.** The only programmatic scroll left
  is `position.scrollTo(edge: .bottom)`, which SwiftUI resolves itself. These
  are deleted:
  - the bottom marker, which becomes the stack's bottom padding
  - every `scrollTo(id:)`
  - `onScrollGeometryChange`
  - `Follow.Extent`, `changed`, `.opening`, and the `fits` case
- **`Follow` keeps three states.**

  ```swift
  // Follow decides whether the transcript keeps to its bottom. While
  // following, the view holds its bottom through size changes. A scroll
  // that ends at the bottom follows. A scroll that ends above it, or an
  // opened disclosure, holds the view still until the user returns it.
  public struct Follow: Sendable, Equatable {
      public enum State: Sendable, Equatable {
          case following   // holds the bottom through size changes
          case scrolling   // the user is moving the view
          case away        // rests above the bottom
      }
      public private(set) var state = State.following

      // holdsBottom is whether size changes keep the bottom in place.
      public var holdsBottom: Bool { state == .following }

      // began records the user starting a scroll.
      public mutating func began()
      // ended records a scroll ending gap points above the bottom, and
      // returns whether the view scrolls to the bottom.
      public mutating func ended(gap: Double) -> Bool
      // opened holds the view still for a disclosure's growth.
      public mutating func opened()
      // returned follows again, as the view scrolls to the bottom.
      public mutating func returned()
  }
  ```

  - `ended(gap:)` with `gap <= 8` sets `.following` and returns true, so the
    view lands exactly on the bottom. Otherwise it sets `.away`.
  - `opened()` turns `.following` into `.away`. Any other state stays as it
    is.
  - `.scrolling` keeps the anchor off under the user's finger. In that state
    the button stays hidden, so it does not flash during a scroll at the
    bottom.
- **The gap is read from the geometry once, when a scroll ends:**
  `contentSize.height + contentInsets.bottom - visibleRect.maxY`, taken from
  the phase handler's `context.geometry`. Content that fits the view gives a
  negative gap and follows, so it needs no case of its own. The view computes
  the gap, and `Follow` applies the threshold.
- **Phases:**
  - A change into a user phase (`tracking`, `interacting`, or `decelerating`)
    from a non-user phase calls `began()`.
  - A change into `.idle` calls `ended(gap:)`, whoever moved the view. This
    covers the iPhone status-bar tap: it now ends away from the bottom and
    shows the button. Today the view snaps back to the bottom.
  - Ox's own `scrollTo(edge: .bottom)` ends at the bottom and follows.
- **Returns to the bottom** call `follow.returned()` and then
  `position.scrollTo(edge: .bottom)`:
  - `.onAppear`
  - the jump button
  - `onChange(of: acting)` when an ID is added
  - a scroll whose `ended` returns true
- **Disclosures:** `setExpanded(id, true)` calls `follow.opened()` in the same
  update as `expanded.insert(id)`. The anchor is therefore off when the row
  grows.

### Ownership

- `follow`, `position`, and `expanded` stay `TranscriptView`'s `@State`,
  living with the view, which #363 keys by session ID.
- Nothing new is stored. Every reader runs on the main actor.

## Check your assumptions

None.

## Test plan

- **The follow rule:** Ox.app logic, in `FollowTests`. The new cases replace
  every case of `changed` and `.opening`:
  - `ended(gap: 4)` follows and returns true.
  - `ended(gap: -300)` follows and returns true. This covers content that
    fits and a view past the end.
  - `ended(gap: 200)` goes `.away` and returns false.
  - `began()` makes `holdsBottom` false.
  - `opened()` while following goes `.away`. While away, it stays away.
  - `returned()` follows from `.away` and from `.scrolling`.
- **Stays at the newest row as rows measure shorter:** Mac UI, new
  `TranscriptTests.testStaysAtTheNewestRowAsRowsMeasureShorter`.
  - A new stand-in command, "wide", in `Script` replies with 30 paragraphs of
    about 60 words.
  - The test opens the Files inspector first, so the transcript loads narrow
    and its rows measure tall. It selects the session, then closes the
    inspector, so the rows measure shorter.
  - It then calls a new helper, `expectAtNewest()`. The helper asserts that
    no Scroll to Bottom button shows. It also asserts that the last
    `row-reply` ends within a bound above the prompt's top edge. The bound is
    16 points above the resting gap the implementer measures on a long
    session.
  - No existing test changes the rows' width after load.
- **Opens at the newest row:**
  - Mac: add `expectAtNewest()` to `testJumpsBackToTheBottom`, after load and
    after the jump.
  - iPhone: this is the guard for the past-end opening. It is the first
    check of the new iPhone test below: on open, the newest row's bottom
    lies at most 48 points above the editor. The resting gap measured 31 to
    33 points; the past-end opening added 52.
  - The implementer runs the iPhone test once with the `.onAppear` scroll
    removed and records in the work log whether it fails. The test stays
    either way, since it observes **Following output**.
- **Opening a running session while its output streams, over a delayed
  connection:** iPhone UI, new
  `PhoneUITests.testOpensARunningSessionAtItsNewestOutput`. The phone reaches
  oxd over the network, and that is where the user sees the defect.
  - `apple/iOS/test.py` gains three things:
    - The stand-in model from `apple/macOS/test.py`. It loads that file with
      `importlib`, starts its `Server`, and passes `-ur-endpoint` and
      `OPENROUTER_API_KEY=stand-in`, as the Mac runner does.
    - A second session, sent "long", then "reason deeply", then, just before
      `xcodebuild`, "slow 900". `Script` reads "slow <seconds>", and "slow"
      alone stays 60.
    - A TCP proxy between the app and oxd that delivers each chunk 150 ms
      late, in order, in each direction. `OX_TEST_ENDPOINT` names the proxy.
  - The test opens the session from the list. Each measurement comes from
    one `app.snapshot()`, so rows that come and go mid-query cannot fail it.
  - Opening: it checks five times over 7 seconds that no Scroll to Bottom
    button shows. It also checks that the lowest row ends at most 48 points
    above the editor.
  - Holding still: it swipes down, records the top of a text whose top lies
    mid-screen, waits 3 seconds of streaming, and checks that the top has
    not moved. That check covers **Following output** while scrolled up,
    which no test checks today.
  - It taps Scroll to Bottom and checks the view is at its newest row.
  - It attaches screenshots: on open, and scrolled up, with content under
    the navigation bar and the composer.
- **Running session on the Mac:** Mac UI, new
  `TranscriptTests.testOpensARunningSessionAtItsNewestOutput`. A session runs
  "long"; the test sends it "slow" through `fixture.call`, selects it, and
  makes the opening and holding-still checks above, with no delay.
- **Reasoning holds its header at the bottom:** extend
  `testReasoningOpensOnAClick` to a session with "long" and then "reason
  deeply". Opening Reasoning leaves its button's `frame.minY` unchanged,
  within 1 point.
- **Kept passing:**
  - #363's `testKeepsItsPlaceAcrossAReconnect`,
    `testSendingReturnsToTheBottom`, and `testAnsweringReturnsToTheBottom`
  - `testJumpsBackToTheBottom`
  - the rest of `TranscriptTests`, and
    `PhoneUITests.testOpenSessionsAndComposeWithReturn`
- **The looks:** both system edges, on both apps.
  - Mac: `make dev`, with a long session scrolled to the middle. Check the
    blur under the toolbar and the fade under the composer.
  - iPhone: the new test's screenshots. Check the blur under the navigation
    bar and the fade under the composer.

## Implementation plan

1. `apple/Sources/OxKit/Follow.swift`: replace the type with the `Follow`
   above. Rewrite `apple/Tests/OxKitTests/FollowTests.swift` with its cases.
2. `apple/Sources/Ox/TranscriptView.swift`, in `TranscriptView`:
   - Delete the marker, `onScrollGeometryChange`, and `extent`. Pad the stack
     on all sides by 20.
   - Add `.scrollPosition($position, anchor: .bottom)` and the size-change
     anchor. Keep the initial-offset anchor.
   - Add `.onAppear`, a phase handler calling `began` and `ended(gap:)`, the
     `acting` handler and the jump button through `returned()` and
     `scrollTo(edge: .bottom)`, and the button shown on `.away`.
   - Rewrite the type's comment.
3. `apple/macOS/test.py`: add "wide" and "slow <seconds>" to `Script` and its
   docstring.
4. `apple/macOS/Tests/TranscriptTests.swift`: add `expectAtNewest()` and the
   tests above.
5. `apple/iOS/test.py` and `apple/iOS/Tests/PhoneUITests.swift`: add the
   stand-in model, the session, the delaying proxy, and the new test.
6. Run `make mac-test`, `make ios`, and `apple/iOS/test.py`. Run
   `make mac-ui ONLY=TranscriptTests` after the iPhone tests finish, then
   take the Mac look.

## Requirement changes

None.
