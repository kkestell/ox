# Unread and notifications

## Plan

`.agents/plans/2026-12-08-013-unread-and-notifications.md`

## Summary

The selected session is marked read while the page is visible and focused, and
a hidden page posts a notification for an unread turn or an approval, withdrawn
once the store no longer calls for it; a click selects its session. The plan's
goal is met. The three "Check your assumptions" entries are marked answered as
planned.

## Departures from the plan

- `noticesIn` keeps the last notice of each kind per session within one batch,
  so two turns for a session in one batch show one notification instead of
  showing and withdrawing the first.

## Decisions

- `notices.test.ts` wires `changed` through `store.subscribe` and calls
  `received` after `apply`, the order `main.tsx` uses, so the tests cover the
  real interleaving of withdrawal and posting.

## Checks run

- `npm run lint` (Biome and `tsc`) — passed.
- `npx vitest run` — 50 passed.
- `npx playwright test` — 68 passed, desktop and phone projects.
- `npx playwright test tests/unread.spec.ts` with `main.tsx` restored to `HEAD`
  — all 6 failed, so the new tests observe the change.
- `make format-docs` — formatted `architecture.md` and `documentation.md`.

## Manual verification

1. Safari in the iOS Simulator marks the opened session read, so iOS reports
   the page focused.

   ```sh
   # scene: one workspace, "Unread one" (unread 4) and "Unread two" (unread 6), both idle
   scripts/screenshots.py serve /tmp/ox-unread-check/scene.json
   go build -o /tmp/ox-unread-check/ox ./cmd/ox
   /tmp/ox-unread-check/ox -socket <oxd.sock> -config <config.json> -web-address 127.0.0.1:0
   xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/"
   axe tap -x 70 -y 228 --udid "$UDID" --tap-style physical
   xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/"
   ```

   After opening "Unread one" and returning to the list, a fresh listing from
   the stand-in shows "Unread one" with its age instead of the Unread mark;
   "Unread two" keeps it.

2. Not run: the plan's desktop check in Chrome and Safari, which needs the
   browser's permission prompt and a system notification answered by hand.
   Nothing this task adds renders in the page, so no desktop or phone
   screenshots apply; the Playwright tests drive both layouts.

## Follow-up work

- The desktop browser check above, by hand: serve a scene, open the relay at
  `127.0.0.1`, allow notifications at the first click, put Ox in a background
  tab, and write a `stand-in/notify` request for `session/unread` to the
  stand-in's socket with `nc -U`.
- The plan recommends an `enhancement` issue for iPhone Web Push; it is not
  filed.
