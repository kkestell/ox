# Review: Local drafts and image attachments

## Scope and coverage

Reviewed staged draft navigation, forms, sidebar rows, create and send-image operations, attachment reads and rendering, browser persistence, and the stand-in against `.agents/plans/2026-12-09-005-drafts-attachments.md`, milestone 4, and the architecture and storage documentation. Traced both editors and the authoritative notification paths. The staged implementation includes parallel controls and approvals changes; their reviews and the grouped draft model picker are separate tasks.

Gaps:

- Integrated Playwright, visual comparison and iOS Simulator checks are assigned to the milestone orchestrator. No live daemon or real browser IndexedDB run was performed in this review.

## Summary

| ID | Severity | Category    | Fix   | Title                                             |
| -- | -------- | ----------- | ----- | ------------------------------------------------- |
| F1 | High     | Correctness | Fixed | Leaving a pending image-only draft loses the image |
| F2 | Medium   | Concurrency | Fixed | Coalesced archive and unarchive retain a file read |

## F1. Leaving a pending image-only draft loses the image

High · Correctness · Fixed · `cmd/ox/web/src/calls.ts:219`, `cmd/ox/web/src/store.ts:110`

A file read takes time, particularly when the browser is writing its image bytes to IndexedDB. Until it publishes the image, an image-only new-session editor has a read ticket but no nonblank prompt. Navigating away discards that slot; launching another New Session from it reuses the same slot and can change its workspace. The original read consequently either loses the user's attachment or adds it to the next editor rather than to its originating draft.

### Evidence

`attachFiles` establishes a read ticket before asynchronously reading and storing the bytes. `routeChanged` discarded a slot solely on `!nonblank(draft)`, and `startDraft` used that predicate for reuse. The later read checks the ticket and drops its result if the slot no longer exists. This is reachable in ordinary use, including switching away as soon as a picker closes.

### Fix

Define a temporary draft as one with neither nonblank input nor pending reads. Use that predicate for route cleanup and New Session reuse, without changing sidebar visibility or storage rules. Release an unselected empty slot if its last read fails. The new call-level regression uses two actual asynchronous attachment reads and switches selection before either resolves; it verifies that the successful image retains its original draft, that the failed empty slot is released, and that the selected session is untouched.

## F2. Coalesced archive and unarchive retain a file read

Medium · Concurrency · Fixed · `cmd/ox/web/src/store.ts:374`

A file read that predates archiving a session must not attach after that session is reopened. When archive and unarchive notifications arrive in the same batch, pruning sees only the final unarchived listing, so the original read ticket survives and its late result attaches.

### Evidence

`apply` reduces the notifications before pruning composers once. Both archive transitions can therefore occur without `pruneComposers` seeing an archived session. The existing archive regression applied each notification independently, masking this path.

### Fix

Clear the archived session's read tickets as the archive notification is reduced. Keep snapshot pruning for an authoritative listing replacement. The existing attachment-read regression now applies archive and unarchive in one batch, then resolves the pending read and verifies it was dropped and that ordinary sending remains available.

## Checks run

- `cd cmd/ox/web && npx vitest run src/{attachment,composer,route,sidebar,store,calls,promptStorage}.test.ts` — 57 passed in 7 files; `.state/drafts/review-unit.log`.
- `cd cmd/ox/web && npx tsc --noEmit` — passed; `.state/drafts/review-typecheck.log`.

## Verdict

F1 and F2 are fixed. The targeted checks pass. Integrated browser and visual validation remains with the milestone orchestrator.
