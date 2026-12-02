# Review of native Ox on iPhone and Mac

## Scope and coverage

The uncommitted `native-iphone` worktree against base `643e133`, checked
against [the approved plan](../plans/2026-12-01-native-iphone.md). The two
changes to the functional requirements match the approved text. Open bug
issues did not cover the findings below. The existing two-request
new-session issue is covered by #289 and #260.

The review traced the Go listener and reply path, the Swift connection and
store lifecycle, and the shared views, project, and iPhone test setup.
The iPhone simulator exercised the live app against the disposable daemon.
There was no physical iPhone available to check the Tailscale device route.

## Summary

| ID | Severity | Category | Action | Status | Title |
| --- | --- | --- | --- | --- | --- |
| F1 | Medium | Settling | Fix | Resolved | A large image drops a progressing iPhone connection |
| F2 | Medium | Requirements | Fix | Resolved | Backgrounding silently cuts off an approval answer |
| F3 | Medium | Correctness | Fix | Resolved | A delayed attachment can disappear when the draft changes workspace |
| F4 | Medium | Requirements | Fix | Resolved | iPhone drop starts reading after the provider access window |

## F1. A large image drops a progressing iPhone connection

Medium · Settling · Fix · `internal/server/conn.go:45`

The TCP listener uses the Unix client's five-second write deadline for
the entire encoded response. A cellular connection can continuously
receive bytes and still exceed five seconds on a supported image. Ox closes
the stream and, on reconnect, requests the same pending image again. A
single image can keep interrupting the session until the user leaves it.
This breaks **Images in the transcript**. A peer that is still reading
also loses its connection and any other requests in flight.

### Evidence

On the current disposable daemon, a fast TCP client received the full
11,565,884-byte base64 field for an 8.67 MB PNG through `session/image`.
At 600 KiB/s, the client received only 3,129,060 bytes and EOF without a
newline at 6.56 seconds. A smaller standalone probe using the unchanged
writer and a 10 MiB image-sized payload independently confirmed
truncation at 5.24 Mbps. `Store.swift` resends `session/image` for each
pending image on reconnect and regenerates the pending state on loss.

### Action

For the remote writer, bound stalls while allowing a message to complete
as long as the peer keeps consuming it. Preserve the bounded backlog and
ordered writes. Keep a focused server regression using a real TCP peer
that makes progress across the stall interval and receives the entire
message. Retain coverage of the stopped-reader bound at the cheapest
layer that observes it.

## F2. Backgrounding silently cuts off an approval answer

Medium · Requirements · Fix · `macos/Sources/OxKit/Store.swift:875`

A user can answer a permission request and immediately switch apps
before the reply reaches the phone. Coming back can show the approval
again with no explanation when the daemon did not receive the answer.
This breaks **Every request settles** and **Lost connection**.

### Evidence

`answer` registers the request only in `Chat.answering` and clears
the existing error. The iPhone scene calls `suspend` in the background.
`failRequests` then clears `answering` for every chat, and records the
error only for other requests under `Chat.request`. A subsequent
snapshot can show the still-pending approval. This was reachable on
unexpected Mac disconnects and now follows an ordinary iPhone lifecycle
operation.

### Action

Settle an unanswered approval as interrupted when its connection goes
away and show the error in the originating chat. Preserve its draft and
let the new snapshot show whether the daemon accepted it. Keep a
`StoreTests` case that answers an approval, suspends before its reply,
and reconnects to verify the error, draft, and lack of automatic resend.

## F3. A delayed attachment can disappear when the draft changes workspace

Medium · Correctness · Fix · `macos/Sources/Ox/ComposerView.swift:59`

Selecting a photo can require time to load its bytes, including from
iCloud. The user can change the workspace while it loads. The attachment
then goes into an unreachable chat and the current draft shows neither
the photo nor an error. This breaks **Attaching images** and **Attached
images in the composer**.

### Evidence

The photo task in `ImageInput.swift` calls an attachment closure formed
with the composer's session ID. In `Store.editNewSession`, a workspace
change allocates a new session ID and moves the existing draft chat.
`Store.attach` accepts any ID, so the eventual completion recreates the
old chat. iPhone paste and drop completions have the same asynchronous
ownership problem when they target the new-session composer.

### Action

Bind pending attachments to the logical draft, whose identity survives a
workspace change. Resolve the completion to that same draft's current
chat. Keep a store test that starts an attachment, changes workspace,
then delivers the bytes and sees the attachment in the visible draft.
A completion for a discarded draft should not affect its replacement.

## F4. iPhone drop starts reading after the provider access window

Medium · Requirements · Fix · `macos/Sources/Ox/ImageInput.swift:87`

Dropping an image from another app can be accepted without attaching
the image. This breaks **Attaching images**.

### Evidence

SwiftUI requires starting access to drop payloads before the `onDrop`
callback returns, though loading may finish later. The callback starts a
`Task` and returns before `loadDataRepresentation` runs. The helper
also waits for each provider before starting the next, so starting the
first load earlier alone would still leave later providers outside
that window. [Apple's `onDrop` documentation](https://developer.apple.com/documentation/swiftui/view/ondrop%28of%3Aistargeted%3Aperform%3A%29-f15m?changes=l_1)

### Action

Start loading all representations inside the callback and collect their
results asynchronously before applying them to the draft. Keep a test
that checks the provider loads start synchronously and the resulting
batch attaches. Exercise a cross-app image drop in the simulator if its
test interface can perform one.

## Checks run

- Reviewed the requirements diff, selected architecture and protocol sections,
  and open bug issues.
- Reproduced the large-message disconnect against the disposable daemon and
  independently against the same writer over TCP.
- Implementation checks reported passing `make test`, `make mac-test` with
  the standalone Command Line Tools (170 tests), iOS simulator and unsigned
  device builds, the repeatable simulator test, and live smoke checks on both
  app builds.
- The physical iPhone connection through Tailscale was blocked by the lack
  of a connected iPhone.

## Verification 1

Reviewed the fixed uncommitted `native-iphone` worktree against base
`643e133`. The focused Go race test and all four focused Swift tests passed.
The implementation record confirms the Go race suite, all 174 Mac tests,
the iPhone simulator UI test and photo smoke, and the unsigned device
build. The simulator did not exercise a cross-app drop, and no physical
iPhone was available for a Tailscale device check.

| ID | Status | Evidence |
| --- | --- | --- |
| F1 | Resolved | The remote writer resumes a timed-out write only when it sent bytes. `TestRemoteConnectionWrites` verifies a complete ordered message over a progressing TCP peer and closure when a reader stops. |
| F2 | Resolved | The store distinguishes a reply in flight from an acknowledged reply. `suspendingSettlesAnApprovalAnswerBeforeReconnect` covers interrupted and acknowledged answers, draft recovery, and reconnect without resend. |
| F3 | Resolved | The attachment receiver tracks the logical draft across workspace and session ID changes and ignores discarded drafts. Both draft attachment regression tests passed. |
| F4 | Resolved | The drop callback synchronously initiates every provider read and then collects the results in input order. `allProviderLoadsStartBeforeTheDropReturnsAndAttachInOrder` verifies the provider lifetime and attachment order. |

No new findings.

## Verdict

Ready to commit.
