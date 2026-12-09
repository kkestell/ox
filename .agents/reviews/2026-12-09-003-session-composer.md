# Session composer review

## Scope and coverage

Reviewed the staged session composer against `.agents/plans/2026-12-09-002-session-composer.md`, milestone 4's Composer requirements and the relevant web client architecture and protocol. Traced the selected-session view, store, draft persistence, RPC settlement, action and keyboard eligibility, popover lifetime, transcript follow wiring, stand-in and related tests. The review relies on the work log's prior visual comparison and iOS Simulator checks for the product layout; this review changes only a test. It does not characterize browser behavior under intentionally overlapping native scroll animations.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Medium | Testing | Fixed | Long-history test races scroll completion and assumes a transcript height |

## F1. Long-history test races scroll completion and assumes a transcript height

Medium · Testing · Fixed · `cmd/ox/web/tests/transcript.spec.ts:195–264`

The long-history test used attachment of each newly admitted station as its cue to issue the next Home. Native keyboard scrolling can continue while older rows are admitted, so attachment is not a signal that the prior keyboard gesture finished. It also assumed exactly four Home gestures, even when one gesture admits several windows. Finally, tuning the first station's paragraph count to make its tool header visible at the admission threshold depended on the available viewport height; adding the composer had already invalidated that assumption once.

### Evidence

The original failing phone trace, `.state/traces/composer-long-history-home-failure.zip`, shows the first Home began at 23074 ms; Station 17 attached at 23285 ms. The next three Home presses began at 23285, 23301 and 23321 ms. All three began at the same recorded transcript scroll offset (-8081), as React mounted additional rows; the final assertion found Station 1 attached but outside the viewport, and the final screencast frame was blank. No scroll-completion event separated those gestures. The prior successful retry in the work log confirms that mounting alone was not dependable synchronization.

A first correction waited for `scrollend` and made the station fixture uniform. Its full run exposed the fixed gesture-count assumption: the phone's first Home reached the real beginning (-8634, Station 1 visible); desktop reached the beginning on the third (-7297, Station 1 visible). The subsequent redundant Home had no movement and therefore no `scrollend` on either platform. Both traces are retained in `.state/traces/composer-review-unnecessary-home-{desktop,phone}.zip`. This is evidence of the test's incorrect assumptions, not a demonstrated failure of a settled Home gesture. The original blank frame occurred with overlapping native scroll gestures rather than a test that waited for each gesture to finish.

### Fix

Register the `scrollend` listener before each keyboard scroll, await it before checking admission and issuing another keyboard scroll. Visit the expected older station names in sequence, issuing further Home gestures only if the next station is not yet attached; scroll once more only if the mounted start has not been reached. Retain the final viewport assertion for Station 1. Use uniform short stations and choose a visible tool header by its accessible name at the measured admission boundary, so the same anchor and disclosure assertions hold as the transcript height changes. No product behavior changes.

## Checks run

- Inspected the original failing Playwright trace and both traces of the first corrected test. The latter check was a failure, not a passing rerun; its missing `scrollend` was explained by the screenshots and recorded offsets and corrected before checking again.
- `make test-web` after the final correction: lint and TypeScript passed, 162 Vitest tests passed, 97 Playwright tests passed on desktop and phone, 11 skipped. Logs: `.state/composer-review-test-web.log` and `.state/composer-review-test-web-final.log`.
- `git diff --cached --check` passed.

## Verdict

The composer implements the planned task. F1 is fixed: the test waits for native scroll completion and no longer assumes a fixed number of gestures or a viewport-specific station height. No product fix was necessary for the observed settled-scroll behavior.
