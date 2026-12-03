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
| F5 | Medium | Correctness | Fix | Resolved | Compact iPhone photos can exceed the attachment limit after conversion |
| F6 | Medium | Requirements | Fix | Resolved | A pending attachment disappears when its draft becomes a session |

## F1. A large image drops a progressing iPhone connection

Medium · Settling · Fix · `internal/server/conn.go:45`

The TCP listener uses the Unix client's five-second write deadline for
the entire encoded response. A cellular connection can continuously
receive bytes and still exceed five seconds on a supported image. Ox closes
the stream and, on reconnect, requests the same pending image again, so
the failure can recur.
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

## F5. Compact iPhone photos can exceed the attachment limit after conversion

Medium · Correctness · Fix · `macos/Sources/Ox/ImageInput.swift:99`

A user can choose a photo taken with the iPhone camera's High Efficiency
setting from Photo Library. Ox can report that the image is larger than
10 MiB even when the selected image is much smaller than that. This
undercuts the approved iPhone photo-attachment behavior. Keep the 10 MiB
limit in **Attaching images**.

### Evidence

The Photos picker requests the original encoding with `.current`. Apple
documents HEIF as the High Efficiency camera format. Since the protocol
does not accept HEIF bytes, `supportedImage` decodes them and always
exports lossless PNG, which is then checked against `maxImageBytes`.
[Apple's camera format documentation](https://support.apple.com/en-us/116944)

A native conversion probe resized the Mac's aerial desktop photograph
to 4600×2587. The HEIC was 1,197,825 bytes. Converting it to PNG yielded
12,693,644 bytes, beyond the 10,485,760-byte limit. A JPEG conversion of
the same image was 1,861,539 bytes. This reproduced the size expansion
with a photograph and the platform image converter. It did not replay
the iPhone picker. The iPhone call path also does the conversion on the
main actor.

### Action

Use an appropriate compressed format when normalizing an iPhone camera
photo for the protocol. Preserve already supported image bytes and the
existing byte limit, and move conversion off the main actor. Keep a
focused check that supplies a camera-sized HEIC and obtains a supported
attachment within the limit, plus verification through the simulator's
Photo Library.

## F6. A pending attachment disappears when its draft becomes a session

Medium · Requirements · Fix · `macos/Sources/OxKit/Store.swift:348`

A user can choose a photo that takes time to load, then send a typed
prompt from the new-session draft while the photo is still loading.
If the session is created before the photo arrives, its completion has
no visible result in the composer or transcript. This breaks
**Attaching images** and **Actions show at once**.

### Evidence

The picker starts a task that can finish after the user has returned to
the composer. `canCreate` allows a text prompt while that task runs.
The success path in `applyCreationReply` sends the prompt already taken
from the composer and clears `newSession`. The live chat remains under
that session ID, but `attachmentReceiver` requires the logical draft to
still exist and returns before applying the delayed result. The same
mechanism was confirmed from source for any delayed picker, paste, or
drop result through that receiver.

### Action

Settle the loading attachment through the draft-to-session transition.
Give it a visible result and preserve the rule that only an explicit
submission sends a prompt. A completion for a discarded draft must still
stay out of a replacement draft. Keep a store regression that completes a
photo after the create response and observes the resulting composer state
without an unsolicited send.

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

## Pull request review

Coral flagged F5 and F6 on PR #312 at `f97de31`. Confirmed F5's size
expansion with an independent conversion probe and traced its iPhone
rejection path. Confirmed F6 by tracing the picker task, first send, and
success transition into the active session's chat.

## Verification 2

Reviewed the Coral fixes in the uncommitted worktree on `f97de31`. All
seven focused Swift tests passed, including the earlier draft movement,
discard, and provider access cases. The implementation record reports
178 passing Mac tests, an unsigned iOS device build, and a simulator
comparison in which the same 4032×3024 HEIC was refused with the size
error before the change and attached through Photo Library afterward.
The Mac app was checked
through the development stack and against the base build's session view.
The Mac attachment paths still use their synchronous readers and pass
the original supported bytes to the store.

| ID | Status | Evidence |
| --- | --- | --- |
| F5 | Resolved | The iPhone imports opaque unsupported image encodings as JPEG off the main actor, retains orientation, and preserves already supported bytes and the 10 MiB limit. `cameraSizedHEICFitsAsJPEG` and `supportedImagesKeepTheirBytesAndSizeLimit` passed. |
| F6 | Resolved | A loading image belongs to the receiving chat, and the composer shows its progress and waits before sending. `firstPromptWaitsForTheImageToBeVisible` and `anImageStartedDuringCreationReachesTheNewSessionWithoutSendingAgain` passed. |

No new findings. The physical Tailscale route and cross-app image drop
remain unverified on a device.

## Verdict

Ready to commit.
