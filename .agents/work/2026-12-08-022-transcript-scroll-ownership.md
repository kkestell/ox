# Stop following on the first reader move away

## Plan

`.agents/plans/2026-12-08-022-transcript-scroll-ownership.md`

## Summary

One upward move outside the 8 px band shows the return button. The view measures movement against its last observed or client-written offset; neither input events nor a later scroll echo are required.

## Checks run

- From `cmd/ox/web`: `npm run build` and `npm run lint` passed. `npx vitest run` passed 124 of 126 initially: two new cases accidentally carried a synthetic overscroll into growth that made that offset reachable. Added the return to the boundary; `npx vitest run src/follow.test.ts` passed all seven cases.
- `npx playwright test --workers=2 --max-failures=1 --output=/tmp/ox-offset-022/playwright` — 80 passed, 10 platform skips, no retries.
- `dprint fmt docs/dev/architecture.md`; `git diff --cached --check`.

## Manual verification

1. The following Playwright interaction drove desktop Chromium at 1440×900 and phone WebKit at 402×778. Inspected `following.png` and `away.png` under `/tmp/ox-offset-022/playwright/transcript-following-*/`: both show New note 50 while following, and Field note 1 with the return button after scrolling away. The single `scrollBy` showed the button before the resize on both platforms.
2. Native Safari on the booted iPhone (iOS 27.2), using the stand-in and AXe physical gestures. From the checkout root:

   ```sh
   go build -o /tmp/ox-offset-022/ox ./cmd/ox && python3 /tmp/ox-offset-022/start-sim.py
   cd /tmp/ox-offset-022
   ./drive.sh stream Live; ./drive.sh swipe; ./drive.sh stream Hidden; ./drive.sh stream MoreAway
   ./drive.sh tap 201 738; ./drive.sh stream Returned
   ./drive.sh tap 295 80; ./drive.sh stream Keyboard; ./drive.sh tap 360 512; ./drive.sh stream AfterDismiss
   ./drive.sh swipe; ./drive.sh tap 295 80; ./drive.sh stream AwayKeyboard
   ./drive.sh tap 360 512; ./drive.sh stream StillAway; ./drive.sh tap 295 80; ./drive.sh tap 201 409
   ```

   The scratch proxy serves a native input only to the Simulator to raise the software keyboard. Opening ended at Field note 80; streaming followed to Live 20. A swipe showed the button; Field notes 52–73 stayed in view as MoreAway 20 arrived. Tapping the button returned to that end and followed subsequent output. With the actual keyboard open, the visual viewport shrank from 714 to 384 CSS px; Keyboard 20 stayed visible. Dismissing it preserved following. While away, Returned 11 remained at the top with the button accessible through keyboard opening, streaming, and dismissal. Tapping the button above the reopened keyboard returned to StillAway 20 and the next output followed to Final 20. Inspected `/tmp/ox-offset-022/native-contact.png`; the individual captures are `sim-*.png` alongside it.
