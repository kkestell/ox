# Transcript subscription and session lifecycle fixes

## Plan

`.agents/plans/2026-12-08-017-transcript-client-fixes.md`

## Summary

Implemented all six planned changes. The transcript owns its projection subscription, the listing transition clears a deleted selection, and read marks deduplicate independently by session and position. Notification and dialog dispatch are typed, and the shared components use one class-name helper.

## Checks run

From `cmd/ox/web/`:

- `npm run lint` — passed Biome and TypeScript.
- `npm run build` — passed.
- `npx vitest run` — 75 passed, including the new selection and pending-mark tests.
- `npx playwright test` — 73 passed, 10 skipped, one failed. The phone approval-notification test timed out; the stand-in daemon reported `ValueError: I/O operation on closed file` in `scripts/screenshots.py` while flushing a notification.
- `npx playwright test --project=phone tests/unread.spec.ts -g 'an approval while the page is hidden'` — passed on its single rerun. Flaky; stopped testing. Original trace: `/tmp/ox-017-evidence/unread-notifications-an-ap-cfa0b-the-session-no-longer-waits-phone/trace.zip`. Full first-run log: `/tmp/ox-017-playwright.log`.

From the repository root, `dprint fmt docs/dev/architecture.md` formatted the changed document.

- `scripts/screenshots.py`: the stand-in `oxd`'s `send` catches `ValueError` alongside `OSError`, so a connection closed between `notify`'s snapshot and its write no longer stops delivery to the remaining connections. User-approved fix for the flaky phone approval-notification test.

## Manual verification

1. The full Playwright run exercised real browser streaming and reconnects at desktop and phone widths. Both transcript tests and the dropped-stream reconnect test passed in both projects. Reasoning screenshots from that run are preserved under `/tmp/ox-017-evidence/transcript-reasoning-*`.
2. Ran the temporary source render probe with `node /tmp/ox-017-probe/probe.mjs`. It instruments function entries in Vite's transform, mounts without StrictMode, opens reasoning, applies twelve text-only batches on successive animation frames, then replaces the same session's history. At 1440×900 Chromium and 402×874 WebKit, Transcript rendered 12 times; App, the mounted layout, Sidebar, SessionRow and Finished rendered zero times during the batches. Reasoning stayed expanded through streaming and refresh. Read all four screenshots: `/tmp/ox-017-evidence/{desktop,phone}-{streaming,refreshed}.png`. No phone layout changed; simulator check not required.

## Follow-up work

- Fix or delete the flaky phone approval-notification test. The fixture is outside the plan's scope; the first-run trace is preserved above. No further reruns.
