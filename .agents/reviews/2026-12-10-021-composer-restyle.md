# Composer restyle: touch targets and live popover positioning

## Scope and coverage

Final scoped review of the staged restyle against `.agents/briefs/composer-redesign.md` and the tasks 1–6 work log. Reviewed the question card, shared menu and popover positioning, and their composer call sites. Read the original visual audit; did not repeat its gallery inspection. The two fixes change target geometry and positioning, not how users answer a question, choose a model, or open a context menu. No guide or interface change is needed for these fixes. Tasks 7–9, including the attachment rejection tiles, are outside this review.

## Summary

| ID | Severity | Category | Fix | Title |
| --- | --- | --- | --- | --- |
| F1 | Medium | Intent | Fixed | Other had a 17-point-wide selector next to an editable field |
| F2 | Medium | Correctness | Fixed | The open model picker stayed behind when a usage warning moved its button |

## F1. Other had a 17-point-wide selector next to an editable field

Medium · Intent · Fixed · `cmd/ox/web/src/ApprovalCard.module.css:197`

In the staged phone layout, Other's selector label was only 17×36 CSS pixels. The neighboring field label was also only 36 high. A user trying to toggle the box could instead put the caret in the field and bring up the keyboard.

### Evidence and fix

On phone WebKit at 402×778, the selector now spans x=17–61, y=613–657 (44×44). The actual input begins where the selector ends: x=61–369 on the same row (308×44). The grid uses the existing 16-point card inset for the left side of the selector; it does not overlap the input. All markers stay at x=33; the named options and Other input share x=61. On the described SQLite option the marker and first line still center at y=512.5. The desktop question layout did not change.

WebKit taps at (18,614) and (60,656) checked and unchecked Other without focusing the input. (62,635) focused the field. In Simulator Safari on `Ox` (iOS 27.2), physical taps at (18,615) and (60,651) changed the switch 0→1→0 without showing the keyboard. (62,633) opened the keyboard; typing `Metrics` selected Other and left Submit visible. The existing Playwright question test also taps the controls separately and checks focus.

## F2. The open model picker stayed behind when a usage warning moved its button

Medium · Correctness · Fixed · `cmd/ox/web/src/Popover.tsx:66`, `cmd/ox/web/src/Popover.module.css:15`

The popover observed the size of the button's parent. Adding a usage chip to the adjacent meter shifted that parent without resizing it. The picker remained open and focused, but no longer pointed to the button that opened it.

### Evidence and fix

Chromium at a fixed 1440×900 received a `session/update` with 94% five-hour usage while Model was open. The meter widened from 44.08 to 118.42 CSS pixels. Before the fix the button's trailing edge moved from x=1195.42 to 1121.08, but the picker's stayed at 1195.42. Now both edges move **1195.42 → 1121.08 → 1195.42** as the warning appears and clears. The dialog remains 320 wide; search keeps focus.

Element menus tell the native popover which button invoked it. CSS anchors the chosen edge, so neither a frame loop nor an observer of neighboring controls is necessary. Point menus still use their visual-viewport coordinate conversion and flip/clamp logic; sheets are unchanged. Removed the now-unused trailing-edge branch and its unit test from the point calculator. The existing desktop model selection test delivers the live warning before capturing the open picker and making a selection. Geometry is measured in the inspection, not asserted by Playwright.

## Checks run

- From `cmd/ox/web`, serially on the corrected build: `npm run lint` passed (Biome, 180 files, and TypeScript); `npx vitest run` passed 284 tests in 27 files (981 ms); `npx playwright test --retries=0` passed 204 with 22 platform skips (54.3 s). No failures, retries, or reruns. The reduction from 285 unit tests is the removed, unused JavaScript trailing-edge calculation.
- Evidence in `.state/restyle-review/`: `before.json`, `after.json`; inspected `phone-other-{dark,light}.png`, `model-warning-{dark,light}.png`, and Simulator `safari-extras.png`, `safari-typed.png`. The before measurements used the handoff relay; the after measurements used this checkout's rebuilt relay. Both were stopped before the final suites.

## Verdict

F1 and F2 are fixed. The contact areas are independent and the open picker follows its moving trigger. No other findings in the reviewed scope.
