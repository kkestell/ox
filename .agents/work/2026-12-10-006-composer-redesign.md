# Composer redesign: box and action cluster

## Plan

`.agents/plans/2026-12-10-006-composer-redesign.md`, task 1 only.

## Summary

The box now holds images, text, and its action row between the queue and the existing settings strip. Working drafts queue by default; steering and replacement are explicit actions. Starting locks the draft in place. Archived sessions show only the archive bar. The meter, request-card replacement, and remaining tasks are untouched.

## Checks run

From `cmd/ox/web/`:

- `npm run lint` (Biome and `tsc`) — passed. Removed a mouse handler from a noninteractive wrapper after the first lint check.
- `npx vitest run` — 266 passed in 27 files.
- `npx playwright test composer.spec.ts drafts.spec.ts approvals.spec.ts controls.spec.ts transcript.spec.ts sidebar.spec.ts --workers=6` — 123 passed, five existing platform-specific skips, no failures, across desktop Chromium and phone WebKit. Initial runs caught two errors in the new tests: the archive text needed its own label element, and setting a stopped session to running is not the same as resuming it. The latter case now sends the next prompt and waits for handoff.

## Manual verification

- Inspected working drafts in both Playwright projects. The first captures exposed a collapsed editor under a queued row with an attachment; removing the old half-frame cap kept the thumbnail, text, and action row visible together. The final dark captures for all seven states are in `.state/composer-task1/{desktop,phone}/`.
- Safari: `scripts/screenshots.py serve follow-ups`; run the printed relay command against this build. Run `xcrun simctl bootstatus "$UDID" -b`, `xcrun simctl ui "$UDID" appearance dark`, then `xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#Wq7vN2kLx4a"` on `Ox` (`EFABDE2B-BFF9-47C8-9B5F-99B8AFC9C227`, iPhone 18 Pro, iOS 27.2). With the keyboard down, `axe tap -x 132 -y 649 --udid "$UDID" --tap-style physical`; `axe type 'Check the caller first.' --udid "$UDID"`. With the keyboard up, the two queued rows, draft, controls and strip remained visible. Inspected `xcrun simctl io "$UDID" screenshot .state/composer-task1/safari.png`. `axe tap -x 355 -y 359 --hold 0.8 --udid "$UDID" --tap-style physical` opened the three-item send menu without queuing the draft.
- `make run-dev` — serving at `http://127.0.0.1:54564`.

## Fixes

Send and Queue keep the message box focused; Playwright checks that clicking Send never blurs it. Only the split menu trigger announces a menu. The send menu highlights Queue on open, and Unarchive uses the shared filled button with a restore icon. Removed the stale CSS comment and extra blank line. Lint passed, Vitest passed 266 tests, and the composer and drafts Playwright specs passed all 34 cases across desktop and phone. Regenerated and inspected `archived.png` and `send-menu.png` in both `.state/composer-task1/` project folders.
