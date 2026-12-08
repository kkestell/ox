# Row titles and trailing marks in the sidebar

## Plan

`.agents/plans/2026-12-08-009-sidebar-titles-and-marks.md`

## Summary

Session rows now end in one mark (waiting, running, unread, background, or age).
Titles fade when cut short, are bold when pinned, waiting, or unread, and
waiting and unread titles shimmer in step except under reduced motion. Ages
refresh every minute, and `session/unread` and `session/read` keep the marks
current. The plan's goal is met.

## Departures from the plan

- The shimmer's easing goes in the `animation` shorthand, not in a keyframe.
  Only the 0–54% segment moves, so the result is the same, and no keyframe
  needs `var()`.
- The mark has `padding-inline-start: var(--space-3)`. With it, the gap after a
  cut title is 12px, the same as the references; with the row's 6px gap alone
  the title ran into the mark.

## Decisions

- Mark icons are `var(--text-xl)` (17px) in both layouts. The references are
  17px on desktop and 19px on phone. `--icon-size` (24px on phone) was clearly
  too large, and no token switches between 17 and 19.

## Checks run

- `make test-web`: lint, 41 unit tests, and 46 Playwright tests pass (10 skipped
  by project), run on the final code.
- `make compare ONLY="parity-sidebar-marks parity-sidebar-priority parity-sidebar-archived parity-sidebar-active"`:
  marks, bold titles, and ages match the references at both widths and in both
  schemes. Two kinds of difference remain, and neither comes from this change.
  The reference ages for "Bump the Go toolchain" and "Sketch the billing page"
  read 6m and 2h, while the scene's `ago` (7 and 180 minutes) gives the web's
  7m and 3h. The reference also shows a draft row, which later work adds.

## Manual verification

1. Fade, shimmer phase, reduced motion, and spinner in the running client,
   probed through `document.getAnimations()` and computed styles in Chromium
   (1440×900) and WebKit (402×778).

   ```sh
   scripts/screenshots.py serve parity-sidebar-priority   # then parity-sidebar-marks
   go build -o .state/task3/ox ./cmd/ox && .state/task3/ox <relay args it prints>
   node .state/task3/check.mjs http://127.0.0.1:<port>
   ```

   Only overflowing titles have the fade mask ("Background and unread: unread
   wins" on desktop, the long "Investigate the p99…" title in both browsers).
   Every shimmer animation has `startTime` 0. With reduced motion there is no
   shimmer animation, and titles stay bold. The spinner animation is running
   in both cases. The screenshots show the shimmer band at the same point in
   every title.

2. Phone layout in Safari, iOS Simulator (iPhone 17, iOS 26.2), light and dark,
   serving `parity-sidebar-marks`.

   ```sh
   xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/"
   xcrun simctl io "$UDID" screenshot sim-light.png
   ```

   The long title fades over its end with no ellipsis, the waiting and unread
   titles shimmer at the same phase, and the marks and ages sit at the trailing
   edge.
