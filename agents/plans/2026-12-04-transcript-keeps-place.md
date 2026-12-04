# The transcript keeps its place on reconnect and returns to its bottom when you act

## Goal

Two breaks of **Following output**, from issue #317 (sweep findings F4 and F5
in `agents/audits/2026-12-01-sweep.md`):

- A reconnect, on the Mac after a lost connection or on iPhone each time the
  app returns from the background, replaces the transcript view with a new one.
  The view jumps to its bottom and every opened reasoning or shell row closes.
  After the change, the same view stays through the reload: a view scrolled up
  stays where it was, and opened rows stay open.
- Sending a prompt or answering an approval while scrolled up leaves the view
  where it was. After the change, either action returns the view to its bottom
  and it follows from there.

## Related code

- `apple/Sources/Ox/TranscriptView.swift:150-177` — `DetailView.content`
  shows `.loading(_, _, previous?)` and `.live(id, _)` in two separate switch
  branches, so SwiftUI gives each its own `TranscriptView`, and the move from
  one to the other drops its `@State` (`position`, `follow`, `expanded`).
- `apple/Sources/Ox/TranscriptView.swift:277-373` — `TranscriptView`, which
  owns the scroll position, the `Follow` rule, and the opened rows.
- `apple/Sources/OxKit/Store.swift:14-22` — `TranscriptLoad`.
- `apple/Sources/OxKit/Store.swift:318-339` — `connected` turns `.live(id, t)`
  into `.loading(id, request, previous: t)`, and the reply turns it back into
  `.live` (`Store.swift:1287-1290`). `Transcript(snapshot:)` builds the same
  rows, with the same row IDs, as the live stream did, so the opened-row set
  and the lazy stack's row identities carry over.
- `apple/Sources/Ox/iOSApp.swift:50-56` — iPhone suspends on background and
  starts on return, which reaches `connected`.
- `apple/Sources/OxKit/Store.swift:606-613`, `:658-663` — `send` and `answer`.
  Every send and every answer, from the composer, the approval card, or the
  Mac's Allow and Deny commands (`apple/Sources/Ox/Commands.swift:33-35`), goes
  through them.
- `apple/Sources/OxKit/Chat.swift:51`, `:63` — `outgoing` (new ID on each
  `take`) and `answering` (a key added only by `answer`).
- `apple/Sources/OxKit/Follow.swift` — the follow rule.

## Decisions

- **Requirements:** **Following output** and **Jump to bottom**. Through a
  reconnect, the view and its state persist; the reloaded transcript's new
  rows are followed when the view was at its bottom and held below the reader
  when it was scrolled up, as with output that streams in. A send or answer
  refused by `oxd` leaves the view at the bottom it returned to, which is where
  the composer's error and the restored draft are read. An answer made by
  another client, or a prompt another client sends, does not move the view:
  only this client's own send or answer adds to `acting` below.
- **Construction:**
  - One transcript view per session across a reload. `TranscriptLoad` gains a
    computed `shown: (id: String, transcript: Transcript)?`, the transcript the
    detail shows: `.live`'s, or `.loading`'s `previous`. `DetailView.content`
    renders one `TranscriptView(...).id(id)` from `shown`, in one branch, ahead
    of the switch over the other states (`.none`, `.loading` with no previous,
    `.failed`). The view's identity is then the session ID alone, so the
    load state cannot split it. `previous` is always the same session's
    transcript (`connected`, and creation's `select(id, previous:
    Transcript())`), so the identity is right in both uses.
  - The moment the user acts is derived, not stored. `Chat.acting:
    Set<String>` is computed: the outgoing prompt's message ID and the keys of
    `answering`. Only `send` (through `take`) and `answer` add to it; a reload,
    a taken prompt, or an ended approval only remove. `TranscriptView` takes
    `acting` and, on a change that adds an ID, returns to its bottom. Reading
    the store's state rather than wrapping the composer's and approval card's
    buttons covers the menu commands and any later entry point.
  - `Follow.returned()` sets the state to `.following`. The view calls it and
    scrolls to the bottom marker, as the jump button does; growth after that
    is followed by `changed`.
- **Ownership:** no new state. `acting` is derived from `Chat`; the scroll
  state stays `TranscriptView`'s, now kept for the life of the session's view.

## Check your assumptions

None.

## Test plan

- `Follow.returned()` from `.away` and from `.opening` gives `.following`, and
  the next content growth scrolls: Ox.app logic, `FollowTests`, new case beside
  the existing state cases.
- `acting` gains the prompt's message ID on `send`, and the approval's ID on
  `answer`; an approval answered elsewhere, and a reload, add nothing: Ox.app
  logic, `StoreTests`, assertions added to
  `sendClearsTheDraftAndTheUpdateSettlesIt`,
  `submitSendsTheAnswerAndHidesTheApprovalWhileInFlight`,
  `answeredElsewhereRemovesTheApprovalAndItsDraft`, and `reconnectsAndReloads`.
- The view keeps its place and its opened rows across a reconnect: Mac UI,
  new `TranscriptTests.testKeepsItsPlaceAcrossAReconnect`. Launch the "long"
  session, send "reason deeply", open Reasoning, scroll up until "Scroll to
  Bottom" shows, `stopDaemon`, `startDaemon`, wait for the "Reconnecting to
  oxd…" banner to go. "Scroll to Bottom" still shows and "Line 80." is not
  hittable; click it, and Reasoning's value is still Expanded. No existing
  test both scrolls and reconnects.
- Sending while scrolled up returns to the bottom: Mac UI, new
  `TranscriptTests.testSendingReturnsToTheBottom`. Launch "long", scroll up,
  `send("back down")`; "Scroll to Bottom" goes and "You said: back down"
  becomes hittable.
- Answering while scrolled up returns to the bottom: Mac UI, new
  `TranscriptTests.testAnsweringReturnsToTheBottom`. Launch "long",
  `send("shell echo hi")`, wait for the approval card, scroll up, click Deny;
  "Scroll to Bottom" goes.
- iPhone shares the fix through `connected`; `make ios` and
  `apple/iOS/test.py` check that its transcript still opens and composes.

## Implementation plan

1. `apple/Sources/OxKit/Store.swift`: add `TranscriptLoad.shown`, with a
   comment that it is the transcript shown, kept across a reload.
2. `apple/Sources/OxKit/Chat.swift`: add `Chat.acting`, with a comment that
   each send or answer adds an ID to it.
3. `apple/Sources/OxKit/Follow.swift`: add `returned()`, and a line in the
   type's comment that a send or answer returns the view to following.
4. `apple/Sources/Ox/TranscriptView.swift`:
   - `DetailView.content`: render the one `TranscriptView(...).id(id)` from
     `store.transcript.shown`, then switch over the remaining states.
   - `TranscriptView`: add `let acting: Set<String>`, and
     `.onChange(of: acting)` that, when the new set holds an ID the old lacks,
     calls `follow.returned()` and scrolls to the bottom marker. Update the
     type's comment.
   - Pass `acting` from `DetailView` (`store.chat(session.id).acting`) and from
     `DraftView` (`store.chat(draft.sessionID).acting`).
5. Tests as listed: `apple/Tests/OxKitTests/FollowTests.swift`,
   `apple/Tests/OxKitTests/StoreTests.swift`,
   `apple/macOS/Tests/TranscriptTests.swift`.

## Requirement changes

None.
