# The transcript keeps its place on reconnect and returns to its bottom when you act

## Scope and coverage

The uncommitted changes on branch `transcript-keeps-place`, base `8e3d190`
(`git merge-base origin/main HEAD`), against
`agents/plans/2026-12-04-transcript-keeps-place.md`, for issue #317. The working
tree changes `TranscriptView.swift`, `Chat.swift`, `Follow.swift`, `Store.swift`,
`FollowTests.swift`, `StoreTests.swift`, and the Mac `TranscriptTests.swift`.

The review traced every path that sets `Chat.outgoing` and `Chat.answering`
(`take`, `restore`, `reconcile`, the taken-prompt update, the ended approval,
the lost connection, and the reload's filter) to confirm that only `send` and
`answer` add to `acting`. It traced every path that builds
`TranscriptLoad.loading` with a previous transcript (`connected` and creation's
`select(id, previous: Transcript())`) to confirm the previous transcript is
always the same session's, and that `Transcript(snapshot:)` replays history
through the same `apply` that assigns row IDs, so opened rows keep their IDs
across a reload. Question forms answer through `Store.answer`, so the
requirement's "answering an approval or a question" is covered.

Gaps:

- No concern reviewers were started: the change is confined to Ox.app's
  transcript view and two derived values, with no new state, request, or
  harness input.

## Summary

| ID | Severity | Category     | Action   | Status | Title                                                  |
| -- | -------- | ------------ | -------- | ------ | ------------------------------------------------------ |
| F1 | Low      | Testing      | Fix      | Resolved | Reconnect test asserts before the reload has arrived   |
| F2 | Low      | Construction | Rejected | —      | Unreachable `.live` branch in `DetailView.content`'s switch |

## F1. Reconnect test asserts before the reload has arrived

Low · Testing · Fix · `apple/macOS/Tests/TranscriptTests.swift:101`

`testKeepsItsPlaceAcrossAReconnect` waits for the "Reconnecting to oxd…" banner
to go, then asserts that "Scroll to Bottom" still shows. The banner goes in
`Store.connected`, the same call that turns `.live` into `.loading(previous:)`
and sends `session/get`. The reload's reply, which turns `.loading` back into
`.live`, comes later. The test's first assertion can therefore run between the
two transitions and check only the first one, while the second, `.loading` to
`.live`, is the other half of the identity split the change removes. The later
Expanded check usually runs after the reply on a local socket, but nothing in
the test waits for it.

### Evidence

From the source: `connected` (`apple/Sources/OxKit/Store.swift:328-348`) sets
`link = .up` and `transcript = .loading(...)` together; the reply handler
(`Store.swift:1300`) sets `.live`. The test's waits (`expectGone(banner)`) end
at the first.

### Action

After `expectGone(banner)`, wait for an element that appears only once the
reloaded transcript is live, then make the assertions. The composer's settings
label is one: `Store.settings(_:)` is nil outside `.live`, so `SettingsLabel`
drops the model name during the load and shows it again with the reply
(`apple/Sources/Ox/ComposerView.swift:262-320`). Waiting for the model name in
`composer-settings` to exist again, after the banner goes, waits for the reload.
Keep the test in `TranscriptTests.testKeepsItsPlaceAcrossAReconnect`.

## F2. Unreachable `.live` branch in `DetailView.content`'s switch

Low · Construction · Rejected · `apple/Sources/Ox/TranscriptView.swift:169`

`case .loading, .live:` shows a progress view, and `.live` never reaches it,
since `shown` catches every `.live` first.

### Action

Rejected: Swift needs the switch to be exhaustive, and the alternatives (a
`default:` branch, or a second enum for "nothing to show") cost more than the
one shared case label. The branch can show nothing wrong.

## Checks run

From the implementing session's final response, on the final tree:
`make mac-test` passed (225 tests), `make ios` passed, `apple/iOS/test.py`
passed, and `make mac-ui ONLY=TranscriptTests` passed (11 tests, including the
three new ones). The change alters how the transcript scrolls and keeps its
rows, not how anything is drawn, and the Mac UI tests observe that directly,
so no screenshot was needed. This review ran no checks of its own.

## Verification 1

The working tree on base `8e3d190`, after the fix for F1. The only change since
the review is in `apple/macOS/Tests/TranscriptTests.swift`. The implementing
session reported `make mac-ui ONLY=TranscriptTests` passed (11 tests). The other
checks cannot observe a change to a Mac UI test and stand from the first round.

| ID | Status   | Evidence                                                                                                                                                                                                                                         |
| -- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 | Resolved | `testKeepsItsPlaceAcrossAReconnect` waits for `menuButton("composer-settings", "Test Model")` after the banner goes. The banner and the model name go together in `connected`, and the name returns only with the reload's `.live`, so the assertions run after the reload. |

No new findings.

## Verdict

Ready to commit.
