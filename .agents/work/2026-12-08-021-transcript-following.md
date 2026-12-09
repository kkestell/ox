# Follow the transcript without moving the reader

## Plan

`.agents/plans/2026-12-08-021-transcript-following.md`

## Summary

The mounted transcript owns its reader position. Output follows the end without moving a reader who has left it, including across refreshes and trips through Files. The return button and phone session frame stay inside the usable viewport.

## Checks run

- From `cmd/ox/web`: `npm run build`, `npm run lint`, `npx vitest run` — passed, 126 unit tests. The initial resize unit assertion incorrectly required a redundant write after the browser had already clamped to the end; the corrected case also checks resizing in the opposite direction.
- `npx playwright test --workers=4 --max-failures=1 --output=/tmp/ox-021/playwright` — 80 passed, 10 platform skips, no retries.
- `dprint fmt docs/dev/architecture.md` and `git diff --cached --check`.

## Manual verification

1. The long-snapshot Playwright interaction drove Chromium at 1440×900 and mobile WebKit at 402×778. Inspected `following.png` and `away.png` in `/tmp/ox-021/playwright/transcript-following-*/` (`/tmp/ox-021/contact.png` combines the four). The last streamed paragraph is visible while following; at the start, the arrow sits centered over the transcript, not in a row.
2. Native Safari, iOS 27.2, booted iPhone `36972A9A-AC4A-4597-9A99-6B1AEB3E63A4`. `/tmp/ox-021/start-sim.py` serves 80 numbered paragraphs and starts the relay; `/tmp/ox-021/simulator.cjs` adds a temporary native input to the served HTML only. Reproduce from the checkout with `go build -o /tmp/ox-021/ox ./cmd/ox && python3 /tmp/ox-021/start-sim.py`, then from `/tmp/ox-021`:

   ```sh
   ./drive.sh stream Live; ./drive.sh swipe; ./drive.sh stream Hidden
   ./drive.sh tap 70 30; ./drive.sh tap 201 738
   ./drive.sh tap 295 80; ./drive.sh stream Keyboard; ./drive.sh swipe 375
   ```

   The opening paragraph in view ended at Field note 80, then Live 20 after streaming. A physical downward swipe moved off the end and showed the arrow. Another stream stayed offscreen. A physical status-bar tap while away left the arrow visible; **no independent jump to the top was observed**. Tapping the arrow returned to Hidden 20. Focusing the native input reduced the visual viewport from 714 to 384 CSS pixels. The new Keyboard 20 remained in view above the keyboard area while pinned; a swipe away showed the reachable arrow in that same area. Inspected `/tmp/ox-021/three.png` and `/tmp/ox-021/keyboard-pair.png`.

3. Completed the native Safari check after review F1. Dismissed the Simulator keyboard onboarding card, rebuilt with `cd cmd/ox/web && npm run build`, then `go build -o /tmp/ox-021/ox ./cmd/ox` from the checkout root. Restarted the stand-in, relay and scratch proxy. The probe also logs each transcript scroll event's offset and maximum; it does not control scrolling. The following results use the reviewed build and physical Simulator taps and swipes. Captured and inspected the `sim-reviewed-*.png` screenshots (scaled copies for inspection) under `/tmp/ox-021/`:

   - Opening and following: Field note 80, then Live 20, fully visible with no arrow (`open`, `live`).
   - Swipe away: Field notes 53–73 remained in view with the arrow above Safari's toolbar, including after Hidden 20 arrived offscreen (`away`, `hidden`).
   - Status-bar tap while away: tapping the time produced no transcript scroll event and left the passage and arrow unchanged (`status-away`). Tapping the arrow returned to Hidden 20, and the next output followed to Returned 20 without an arrow (`return`, `follow-resumed`).
   - Status-bar tap while following: the settled transcript at offset 3562 of 3562 did not move, and no arrow appeared. The next output followed to AfterStatus 20 (`status-following`, `post-status`). Neither tap triggered a native jump, so the second-move/top condition was not reached in Safari; the policy and gestureless Playwright cases exercise that rule. Scroll evidence is in `proxy.log`.
   - Keyboard while following: the actual QWERTY grid and keyboard accessory bar appeared, and the usable visual viewport contracted from 714 to 384 CSS px. Keyboard 20 remained fully visible above them after new output (`keyboard-follow`). Tapping the keyboard's checkmark dismissed it, restoring 714 px with Keyboard 20 still at the end. Subsequent output followed to Dismissed 20 (`dismiss-follow`, `dismiss-follow-stream`).
   - Keyboard while away: reopened the keyboard, swiped down, and saw Keyboard 20 through Dismissed 9 in view with the arrow above the actual key grid. AwayKeyboard 20 arrived without moving that passage (`keyboard-away`, `keyboard-hidden`). Dismissing the keyboard preserved the arrow and top passage as the viewport grew; StillAway 20 stayed offscreen after further output (`dismiss-away`, `dismiss-away-stream`). Reopening preserved the away state; tapping the reachable arrow above the keyboard returned to StillAway 20 and dismissed the keyboard (`reopen-away`, `keyboard-return`).

## Follow-up work

None. The native Safari check is complete; all observed transitions satisfy the following rules. The status-bar tap was a no-op in this Simulator Safari configuration, so it did not exercise the conditional gestureless jump transition natively.
