# Native Ox on iPhone and Mac implementation

[Approved plan](../plans/2026-12-01-native-iphone.md) · [Review](../reviews/2026-12-01-native-iphone.md)

Ox uses the shared session views and store on both platforms. The iPhone
keeps one Mac endpoint and reaches its daemon through Tailscale Serve
without Ox credentials. The Mac and harnesses continue using the Unix
socket. Both approved functional requirements are in the requirements
document.

## Review fixes

- F1. The remote writer resumes a partial write after a deadline when
  bytes moved. It closes after a deadline without progress. A real TCP
  peer verifies that a long write finishes intact ahead of the next
  message. A stopped peer verifies the stall bound.
- F2. The store distinguishes a pending approval answer from a reply
  that accepted it. Suspending the link fails an interrupted answer in
  its originating chat and preserves the draft until the fresh snapshot
  shows the approval's outcome.
- F3. An attachment completion follows the identity of its new-session
  draft when the draft changes workspace. A completion for a draft that
  ended is discarded.
- F4. Drag and drop starts each provider load while SwiftUI is still
  handling the drop. Asynchronous collection preserves the order of the
  images. The test controls when the providers complete.

## Coral fixes

- F5. The prior Photo Library flow refused a 4032×3024 HEIC in the iPhone
  simulator. The 5.95 MB source expanded to a 27.55 MB PNG in an ImageIO
  probe. The new flow encodes opaque unsupported representations to JPEG
  off the main actor, preserves orientation and supported image bytes,
  and still applies the 10 MiB limit. The same HEIC attached through
  Photo Library after the fix.
- F6. The prior store discarded a delayed image after creating the first
  session. Each import now belongs to the existing chat and moves with it.
  The composer shows its progress and holds Send until the images settle.
  An import started after Send can still arrive in the resulting composer
  without submitting another prompt.

## Verification

- The Go race suite passed on the initial implementation. All 178 Mac
  tests, the credential-free iPhone simulator test, and the unsigned iOS
  device build passed after the Coral fixes.
- The focused review regressions failed in isolated copies with the
  corresponding behavior reverted.
- The simulator test opens an existing session, returns to the sidebar,
  adds a workspace, opens a draft from its menu, and enters a multiline
  prompt. Disposable simulator smoke checks also covered sending to
  Haiku, allowing a Bash call after returning from the background, and
  attaching a PNG from Photo Library. The photo check also passed after
  the review fixes.
- The Mac app was inspected through the disposable development stack.
- No physical iPhone was connected for a Tailscale route check. The
  simulator checks did not exercise cross-app drag and drop.

## Shared client directory

Moved the platform sources and build files from `macos/` to `apple/`.
Updated the Mac build and development commands, Xcode simulator runner,
ignore rules, and source map. The review's original paths refer to the
pre-move revisions.

`make test`, `make mac-test` with the Command Line Tools (178 tests),
and the iPhone simulator test passed from the new location.
`make dev` launched the Mac app from `apple/build/Ox.app`.
