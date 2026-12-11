# Composer redesign, task 8: attachments

## Scope and coverage

Reviewed the staged web changes on `1f261f2d` against task 8 of `.agents/plans/2026-12-10-006-composer-redesign.md`, the linked brief and rationale, D2/D14/D28 and P8. Traced picker, paste and drop through file signatures, size checks, storage, queue patches and sending; checked modal input and focus, including the shared alert/confirmation/prompt/settings paths. Compared the scoped dark/light renders at both widths and the worker's real Safari `Ox` captures. No new Simulator or Home Screen run; guides belong to task 9. No product or test changes made in review.

## Initial findings

| ID | Severity | Category | Fix | Finding |
| --- | --- | --- | --- | --- |
| F1 | High | Correctness | Trivial · open | Holding Escape to dismiss a preview can stop the turn |
| F2 | Medium | Correctness | Trivial · open | A queued edit silently drops a second paste during a read |
| F3 | Medium | Concurrency | Trivial · open | Queued edits use a stale retained-image budget |
| F4 | Medium | Intent | Trivial · open | Earlier rejection tiles move behind later accepted images, out of view |
| F5 | Low | Correctness | Trivial · open | Dropping a file on the image viewer edits the draft underneath |

## F1. One held Escape closes the preview and interrupts the agent

High · Correctness · Trivial · `cmd/ox/web/src/Dialog.tsx:47–56`, `cmd/ox/web/src/useComposerKeys.ts:6–12`.

Opened an attached image in a working desktop session. The initial Escape keydown closed the dialog with no RPC. Before keyup, a repeated Escape keydown reached the restored thumbnail and issued **`session/interrupt`**. Closing a preview is not a request to stop the running turn. Consume repeats from a dismissal, leaving a fresh Escape available to cancel an editor or stop the turn. Exercise both keydowns before keyup in the existing preview case. Reproduction: `budget.mjs`, `budget.json` below.

## F2. A second queued-editor paste disappears

Medium · Correctness · Trivial · `cmd/ox/web/src/useFollowUps.ts:67–69`, `cmd/ox/web/src/FollowUps.tsx:89–94`, `cmd/ox/web/src/Composer.tsx:216–221`.

With a queued row's retained-image fetch held, pasted a PNG, then pasted a second PNG and a PDF before releasing the fetch. Both Chromium and phone WebKit showed only the retained image and the first PNG. No tile reported the PDF or the discarded PNG. The paste handler prevents the default; `attach` returns without processing the batch when `editing.reading` is true. Serialize these batches for the same live edit, as the ordinary prompt does. Cancel, handoff or reopening even the same row must still invalidate old work. Evidence: `probe.json`, `afterTwoPastes`.

## F3. The queued edit's budget does not track its current retained IDs

Medium · Concurrency · Trivial · `cmd/ox/web/src/useFollowUps.ts:70–94,106–107`.

A local edit filled the budget exactly. A second client then added a 5,862-byte image to the same row. The first client **displayed all three thumbnails**, so the notification had arrived, yet still enabled Save and posted the local image. The resulting 10,491,622 bytes exceed the 10,485,760-byte limit; production `resolvePrompt` refuses this patch (`internal/server/methods.go:649–654`). The stand-in was used to inspect the client request, not to establish server enforcement. The patch itself correctly omitted untouched text and IDs.

The converse is also reachable: start adding an exact-cap PNG, remove the only retained image while its size fetch is pending, then release the fetch. The editor rejects the PNG even though the budget is empty. Reattaching the identical file succeeds. Base the budget and Save eligibility on current retained IDs and local removals/additions; resolve reads against that current edit, not its initial row snapshot. No protocol change is needed. Evidence: `remote.json`, `budget.json`.

## F4. A rejected first file can be hidden behind the rest of the batch

Medium · Intent · Trivial · `cmd/ox/web/src/Attachments.tsx:105–134`, `cmd/ox/web/src/attachment.ts:43–69`.

Pasted a PDF first, then nine valid images. Both browsers placed the PDF tile **last**, 864 CSS px from the start of a strip whose visible width was 766 on desktop and 336 on phone, with scroll position zero. The visible result looked like success. Four later thumbnails already suffice on the phone. The rationale's decision 7 puts the error “where the image would have been,” so it cannot be missed. Keep accepted and rejected items in selection order when rendering the strip, without persisting or sending the rejected files. Evidence: `probe.json`, `strip`.

## F5. A drop on the modal changes the hidden editor

Low · Correctness · Trivial · `cmd/ox/web/src/Attachments.tsx:54–65,86–91`.

Dropped a PNG and a PDF **on the image inside the open viewer**. In both browsers its drop bubbled to the editor's handlers: closing the viewer revealed an extra image and a new rejection. The only intended drop target is the box or queue editor, not the preview. Isolate the preview's file drag/drop events, including suppressing default file navigation there. Keep ordinary drops on the visible editor working. Evidence: `probe.json`, `afterViewerDrop`.

## Checks run

- Scoped probes and outputs: `.state/composer-task8/review/{probe,budget,remote,lifecycle}.{mjs,json}`. Used the worker's task 8 relay binary with an isolated instance of `.state/composer-task8/scene.json`; shut both down after the checks. No external check blocker.
- Mixed files: an image named `.txt` attached by signature, a PDF declared `image/png` was rejected. With the read gated across a session switch, neither tile appeared in the other session. Both appeared on return. Reload kept only the image; removing it left zero IndexedDB image keys and `ox.messages` empty. Traced session deletion/archive to ticket invalidation and unused-byte cleanup. Rejections are absent from storage encoders and wire prompts; submit/create clears them; held images in a refused send remain recoverable.
- Wheel zoom enlarged the desktop image from 900 to 1,462 CSS px; a double tap started zooming the WebKit image. A normal Escape closed the preview and restored the thumbnail on both engines. Existing non-image dialogs retain native cancel/closing-form behavior and do not run the image close callback.
- Visual evidence: `.state/composer-task8/review/{tiles,previews}.png` are scoped crops/contact sheets of the worker's images, not new simulations. Rejection-only and mixed tiles align with text at x=477.5 desktop / 33 phone. The dashed target covers only the box; accepted/rejected controls are distinct in both themes. Phone preview/remove have separate 44 px targets; measured the modal close at 44×44 on phone and 32×32 on desktop. Safari dark/light captures show the full-page image and accessible header close; the post-close capture retains the queued text and image.
- Validated the worker's `lint.log`, `vitest.log` (**285 passed**, 27 files), `playwright.log` (**206 passed**, 22 platform skips, no retries or flaky results). Read the signature/size/failed-read tests and the two-browser edit patch, send, dismiss, reload and image-only draft cases. Did not rerun those full suites. `git diff --cached --check` passed. Reviewed code +340/−91 and tests +86/−12, excluding the work record.

## Initial verdict

Do not commit task 8 as originally staged. F1–F5 were reproducible; the resolution below supersedes this verdict.

## Resolution — F1–F5 closed

| Finding | Before | After |
| --- | --- | --- |
| F1 | A second Escape keydown before release stopped the turn. | Holding Escape closes only the preview; no interrupt, editor cancellation or lost focus. After keyup a fresh Escape sends one interrupt. |
| F2 | A second paste disappeared during a retained-image read. | Both mixed batches appear in order. Closing or losing the edit drops the entire pending queue, even when the same row is reopened. |
| F3 | Removing a retained ID did not free space, and a remote addition still allowed an oversized patch. | The first attempt accepts the exact 10 MiB file after removal. A remote addition brings the total to 10,491,622 bytes: Save disables with an explanation, Return sends no patch, and removing the extra image enables Save. |
| F4 | The rejected first file appeared after nine images, at x=864 in the strip. | The first tile is the PDF at x=0 in both strips (desktop 766 px; phone 336 px). Later batches append without moving it. Reload restores just the nine images. |
| F5 | Dropping on the modal attached files to the underlying editor. | File drag-enter, drag-over and drop on the viewer prevent the default and do not change the editor; dropping on the box still attaches. |

Corrected probe and observations: `.state/composer-task8/fix/check.{mjs,json}`. Inspected the four `{desktop,phone}-{dark,light}-strip.png` crops there. No CSS, viewport, or phone target geometry changed in the fixes; no new Simulator gallery. Regression tests cover both layouts, held/fresh Escape, invalidation on Cancel and handoff, the byte limit, mixed order, and the two drop targets. Final suite checks are recorded in the task 8 work log.
