# Review: keep the transcript at its bottom with SwiftUI's own scroll anchors

## Scope and coverage

Reviewed the uncommitted working tree on branch `transcript-past-end` against base `4c7cd893d9930718beeaafe3b2dedd075ea8f52b` (`origin/main`), with the plan `agents/plans/2026-12-04-transcript-chat-scroll.md`. The tree changes `apple/Sources/Ox/TranscriptView.swift`, `apple/Sources/OxKit/Follow.swift`, `apple/Tests/OxKitTests/FollowTests.swift`, `apple/iOS/Tests/PhoneUITests.swift`, `apple/iOS/test.py`, `apple/macOS/Tests/TranscriptTests.swift`, and `apple/macOS/test.py`.

The paths checked: the iPhone status-bar tap, a reconnect (#363's view kept by session ID), a send or answer while scrolled up, a disclosure opened at the bottom and in a short transcript, the keyboard showing and hiding on iPhone, a push to Files and back on iPhone, and opening the user's real sessions on main and on the branch. A child session reproduced the iPhone paths in its own Simulator, with temporary tests it removed.

Gaps:

- The two longest of the user's sessions are parked top-level sessions the iPhone list did not show, so they were not opened.
- The real-session comparison ran without network delay.

## Summary

| ID | Severity | Category     | Action | Status | Title                                                                  |
| -- | -------- | ------------ | ------ | ------ | ---------------------------------------------------------------------- |
| F1 | Medium   | Correctness  | Fix    | Open   | Returning from Files on iPhone throws away the reading place           |
| F2 | Medium   | Correctness  | Fix    | Open   | Opening a disclosure in a short transcript shows Scroll to Bottom      |
| F3 | Medium   | Intent       | Fix    | Open   | The status-bar tap leaves the view at the top with no way back         |
| F4 | Medium   | Testing      | Record | Open   | The reported past-end opening has no reproduction on main or the branch |
| F5 | Low      | Correctness  | Fix    | Open   | Scroll to Bottom disappears during every scroll while scrolled up      |
| F6 | Low      | Testing      | Fix    | Open   | The iPhone check passes when the newest row sits under the composer    |

## F1. Returning from Files on iPhone throws away the reading place

Medium · Correctness · Fix · `apple/Sources/Ox/TranscriptView.swift:332`

On iPhone, Files pushes the file tree onto the same navigation stack as the transcript. Going Back makes the transcript appear again, and `.onAppear(perform: returnToBottom)` runs again. A user who scrolled up to read, checked a file, and came back lands at the bottom, with the place lost and the Scroll to Bottom button gone. Before the change, nothing scrolled on appear, so the place stayed. This breaks **Following output** ("Scrolled up, it holds still").

### Evidence

Reproduced on the branch's iPhone build: scrolled up, "Line 51." at y=452 with the button showing; Files, then Back, then 2 s: "Line 51." at y=−235, no button, the newest row 32 pt above the editor.

### Action

Return to the bottom on appear only on the view's first appearance for its session, not on each reappearance after a push. Add an iPhone UI test in `PhoneUITests`: scroll up, push Files, go Back, and check that a mid-screen text keeps its position within 1 point and the button still shows.

## F2. Opening a disclosure in a short transcript shows Scroll to Bottom

Medium · Correctness · Fix · `apple/Sources/OxKit/Follow.swift:40`

`opened()` turns `.following` into `.away` whatever the geometry, and only a user scroll ending or a return to the bottom changes it back. In a transcript shorter than the view, opening Reasoning or a shell call shows the Scroll to Bottom button with nothing below it, and the view stops following: once later output grows past the screen, it runs off below the composer until the user taps the button. The code before the change resolved this case from the geometry (`openingInContentThatFitsFollows`), and the change moved `testReasoningOpensOnAClick` from a short transcript to a long one, so no test reaches it now.

### Evidence

Reproduced on iPhone: a session with one "reason deeply" turn, 440 pt between the newest row and the editor; after opening Reasoning, 414 pt, nothing below, and the button showing. The source trace gives the same result on the Mac.

### Action

Fix at the cause: whether the view is away comes from where the view rests, so `.away` must not hold while the bottom is in view. Opening a disclosure should hold the view still only while the opened content pushes the bottom below the visible area, and the state should return to following once the bottom is in view without a scroll. Read that from the scroll geometry, as a state change only; keep `scrollTo(edge: .bottom)` the only programmatic scroll. Keep the opened header still at the bottom of a long transcript, which `testReasoningOpensOnAClick` checks. Add a Mac UI test in `TranscriptTests` with a short "reason deeply" session: opening Reasoning shows no Scroll to Bottom button. Add the matching `FollowTests` case for the rule.

## F3. The status-bar tap leaves the view at the top with no way back

Medium · Intent · Fix · `apple/Sources/Ox/TranscriptView.swift:336`

The plan says the status-bar tap "now ends away from the bottom and shows the button", through `onScrollPhaseChange` reaching `.idle`. It does not: the tap's scroll to the top reaches no phase the handler acts on, so `follow` stays `.following` while the view rests at the top. No Scroll to Bottom button shows, which breaks **Jump to bottom** ("While the transcript is scrolled up from its bottom, the user can return it to its bottom in one step"). The view does hold still as output streams.

### Evidence

Reproduced on iPhone with a streaming session: after the status-bar tap the first row sat under the navigation bar and the newest row was 702 pt below the editor; no button 3 s and 7 s later; "Line 9." held at y=439 across 4 s of streaming.

### Action

The F2 fix gives the cause its remedy: when `.following` and the bottom leaves the visible area outside a user scroll, `follow` goes `.away`. The size-change anchor keeps the bottom in view while following, so streaming output does not reach this. Add the status-bar tap to `PhoneUITests.testOpensARunningSessionAtItsNewestOutput` (tap the top of the screen, then check that the button shows and the view holds still).

## F4. The reported past-end opening has no reproduction on main or the branch

Medium · Testing · Record · `apple/iOS/Tests/PhoneUITests.swift:121`

The user's bug is that on iPhone the transcript often opens resting past its end. Nothing reproduces it with Ox's own code. The plan records that main showed no past-end state over the 150 ms proxy. The implementer found the new iPhone test passes with the `.onAppear` scroll removed. Here, the user's four longest openable sessions, with tool calls, code blocks, and reasoning, opened at 32 to 33 pt above the editor on both main and the branch, on open and 5 s later. The change removes the mechanism the plan blames (a scroll to a marker placed from estimated row heights), and the plan's synthetic probe shows that mechanism can leave a lazy list past its end, but no test fails on main for the reported behavior, so neither the cause nor the fix is confirmed. `expectAtNewest` reads as the guard for the past-end opening and is not one.

### Evidence

The plan's Decisions ("Today's code did not show the past-end state in real Ox over the proxy"), the implementer's report on the iPhone test without `.onAppear`, and the child session's measurements on both builds against the user's oxd (no delay): 32.7/32.7 vs 32.0/32.0, 32.0/32.0 vs 32.0/32.0, 32.3/32.3 vs 32.0/32.0, 33.0/33.0 vs 32.0/32.0.

### Action

Open a `bug` issue, "The transcript sometimes opens past its end on iPhone". Worst cost: the user sees empty space above the composer with no Scroll to Bottom button, and has to drag to recover. Found by the user's report; not reproduced on main over a 150 ms proxy or against the user's real sessions without delay. It waits on a reproduction, such as the conditions of the user's own phone (network, session size, device). The pull request for this change refers to the issue instead of closing it, unless a reproduction on main appears first.

## F5. Scroll to Bottom disappears during every scroll while scrolled up

Low · Correctness · Fix · `apple/Sources/OxKit/Follow.swift:23`

`began()` sets `.scrolling` from any state, and the button shows only in `.away`. So while the user is scrolled up, the button disappears whenever a finger or trackpad moves the view, and comes back when the scroll settles. Chat apps such as Messages keep the button visible while the user scrolls through history. The plan's reason for `.scrolling`, no flash during a scroll that starts at the bottom, needs only the `.following` case.

### Evidence

From the source: `began()` assigns `.scrolling` unconditionally; the overlay tests `follow.state == .away`.

### Action

Make `began()` turn only `.following` into `.scrolling`, and leave `.away` as it is; `ended(gap:)` already decides both. Add a `FollowTests` case: `began()` while away stays `.away`.

## F6. The iPhone check passes when the newest row sits under the composer

Low · Testing · Fix · `apple/iOS/Tests/PhoneUITests.swift:121`

The iPhone `expectAtNewest` checks only that the newest row ends at most 48 pt above the editor. A view that follows but rests short of its bottom, with the newest row under the composer, gives a negative gap and passes. The Mac helper checks `gap >= 0`.

### Evidence

From the source: `XCTAssertLessThanOrEqual(gap, 48, …)` with no lower bound.

### Action

Add `XCTAssertGreaterThanOrEqual(gap, 0, …)` to the iPhone `expectAtNewest`.

## Checks run

- No suite rerun. The implementer reports `make mac-test` (217 tests), `apple/iOS/test.py` (both tests), and `make mac-ui ONLY=TranscriptTests` (13 of 13) passing on the final tree, with screenshots of both scroll edges on iPhone and Mac.
- Reproductions on the iPhone 17 Simulator (iOS 27.2), in a disposable Simulator, with temporary tests removed afterward: keyboard show and hide (not reproduced: the newest row stayed 32 pt above the editor with the keyboard up), status-bar tap (F3), short-transcript disclosure (F2), Files and back (F1), and the user's real sessions on main and the branch (F4).
- Source checks: no code from the marker design remains (`Extent`, `changed`, `.opening`, `userScrolled`, `scrollTo(id:)`, `onScrollGeometryChange`, the bottom marker); the reconnect keeps one view for the session (`TranscriptView(...).id(shown.id)`), so `.onAppear` does not run on a reload; a send or answer while scrolled up returns through `returnToBottom`, covered by #363's tests.

## Verdict

Fixes needed: F1, F2, F3, F5, F6, and the issue for F4.
