# Screenshot animation handling and row fade review

## Scope and coverage

Reviewed the staged change in `scripts/webshot.mjs` and the title fade in
`cmd/ox/web/src/Row.module.css`, against the fade requirement in
`.agents/plans/2026-12-08-009-sidebar-titles-and-marks.md`. Traced the capture
loop, its page and element screenshot paths, the installed Playwright's
animation handling, the row's title and focus ring structure, and every
animation defined in the current web client.

Gaps:

- Did not recapture every scene or repeat the implementation's iOS Simulator
  check. Checked the two relevant browser engines, the existing captures in
  both layouts, and the animation definitions common to all scenes. Finite
  document-timeline animations and CSS transitions are not currently used by
  the client, so exercised those in a focused browser probe.

## Summary

No findings.

## Checks run

- Inspected the installed Playwright screenshot implementation. It finishes
  finite animations and cancels infinite ones when animations are disabled,
  without exempting scroll timelines. The capture helper now makes that
  distinction. Since the scene's context closes immediately after capture,
  infinite animations do not need to be resumed.
- In headless Chromium at desktop width and WebKit at phone width, loaded the
  actual row, sidebar, and token CSS with fitting and overflowing titles, a
  shimmering long title, a running spinner, a finite opacity animation, and
  a CSS opacity transition. Executed the helper's freeze loop. Only the
  overflowing titles retained the fade; the shimmer returned to its base
  background position, the spinner stopped at its base orientation, and the
  finite animation and transition reached their end values. Two successive
  screenshots were byte-identical in each engine. Then exchanged the fitting
  and overflowing titles' text: the mask appeared and disappeared as expected.
- Inspected the existing `parity-sidebar-marks` light and
  `parity-sidebar-priority` dark web captures at desktop and phone widths.
  The truncated titles fade, while fitting titles remain fully legible and
  the trailing marks retain their appearance.

## Verdict

Ready. The current client's only document-timeline animations are the
shimmer and spinner. The helper captures both at rest and leaves the fade's
scroll timeline intact. No changes or product decisions are needed.
