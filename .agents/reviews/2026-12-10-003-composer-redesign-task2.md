# Composer redesign, task 2: meter for context and usage

## Scope and coverage

Reviewed the staged change for task 2 of `.agents/plans/2026-12-10-006-composer-redesign.md` against the plan's task 2 section, its Decisions ("Usage at risk", "Pickers", "Names", "Interim states") and Check your assumptions 6, and the brief `.agents/briefs/composer-redesign.md`. Code: `Meter.tsx`, `Meter.module.css`, `Picker.tsx`, `Picker.module.css`, `Sheet.tsx`, `Sheet.module.css`, `usage.ts`, `stripFit.ts`, `useStripFit.ts`, `protocol.ts`, `tokens.css`, and the `Composer.tsx` and `Composer.module.css` changes, with their callers and dependencies (`SessionDetail.tsx`, `store.ts` `projectUsage`, `Popover.tsx`, `SettingsControl.tsx` `data-fit-part`, `useComposerKeys.ts`, `clock.ts`, `layout.ts`) and the changed Vitest and Playwright cases. Task 1 (`1501b290`) is outside the scope.

Screenshots: `meter`, `meter-open`, `meter-warning`, and `strip-narrow` in `.state/composer-task2/desktop/` and `.state/composer-task2/phone/`, compared with [D10; A], [D17; F], [D24], and [D25]. Every difference from the wireframes is one the plan accounts for: the mode chip is absent until task 3, the legend reads "│ = even pace" as the plan words it, the phone's warning strip drops the effort to fit the chip as the strip's drop order requires, and the model name truncates past the last fit as `stripFit.ts` documents. No screenshot finding.

The flaky desktop command-completion case (`tests/controls.spec.ts:272`, not `composer.spec.ts`) is diagnosed from `.state/composer-task2/command-completion-failure.zip` as F2.

As requested, no finding is fixed. Each one's fix label says whether its fix is simple or complex.

Gaps:

- The sheet was not checked in the iOS Simulator; the review relies on the work log's Safari run.

## Summary

| ID | Severity | Category    | Fix           | Title                                                              |
| -- | -------- | ----------- | ------------- | ------------------------------------------------------------------ |
| F1 | Low      | Correctness | Open · simple | Warning and risk thresholds disagree with the rounded figures shown |
| F2 | Low      | Testing     | Open · simple | Command completion moves the caret a frame late, so the test flakes |

## F1. Warning and risk thresholds disagree with the rounded figures shown

Low · Correctness · Open · simple · `cmd/ox/web/src/usage.ts:52`, `cmd/ox/web/src/usage.ts:41`

The meter shows rounded percents but warns on the raw values. Context from 84.5% up to 85% reads "85%" in the strip and the popover with no inversion; the plan's rule is "warns (85% or more)", and the interface will document the meter as inverting at 85%. A usage window from 89.5% up to 90% reads "90%" in the popover with no "5h 90%" chip (`usage.ts:34` rounds, `usage.ts:41` compares `used_percent >= 90`). Every session whose context grows past 84.5% passes through the first band.

### Evidence

`usage.ts:52`: `percent: Math.round(fraction * 100), warning: fraction >= 0.85`. For 846 of 1000 tokens, `percent` is 85 and `warning` is false. The Vitest case uses a window of 100 tokens, where both agree, so it does not reach the band.

### Fix

Compare what is shown: `warning: percent >= 85` from the rounded context percent, and `Math.round(window.used_percent) >= 90` for the window's risk. Add 84.6% context and an 89.6% window to the two `usage.test.ts` cases.

## F2. Command completion moves the caret a frame late, so the test flakes

Low · Testing · Open · simple · `cmd/ox/web/src/useCommandMenu.ts:57`

The cause is in the composer, not in the test, and neither task 1 nor task 2 introduced it: the line dates from `61e2792a`. `accept` sets the text with `onEdit(value)` and then moves the caret to the end in a `requestAnimationFrame` callback. When the next input arrives within that frame, the late `setSelectionRange` lands in the middle of it. Playwright's `fill` selects the box's text and then inserts the new text as two steps; when the deferred callback runs between them, it collapses the selection to the end, and `/CO` is appended to `/skill-7 ` instead of replacing it. A person cannot select and type within one frame of Tab, so only the test is affected.

### Evidence

The trace shows Tab finishing at 19300.5 ms and `fill("/CO")` running from 19307.0 to 19309.1 ms, inside the frame scheduled by the Tab. The failure's page snapshot shows the focused box holding `/skill-7 /CO`, so the insert went to the end of the box with nothing selected. The next assertion found no options because `/skill-7 /CO` names no command.

### Fix

Move the caret synchronously once the new value is committed: wrap the edit in `flushSync(() => onEdit(value))` and call `editor.current?.setSelectionRange(value.length, value.length)` right after it, dropping the `requestAnimationFrame`. The test needs no change.

## Checks run

- Read the staged diff and the code it calls; traced `usage` updates from `session/update` and history through `projectUsage` to `usageAt` and the meter, and the strip's fit through `useStripFit` and its CSS.
- Compared the eight task 2 screenshots with `desktop.png` [D10, D17, D24, D25] and `phone.png` [A, F].
- Read the failing trace's action log, call log, and page snapshot; `git blame` on `useCommandMenu.ts:52-58`.
- Lint, Vitest, and Playwright were not rerun; the parent session runs them, and neither finding needed a run to confirm.

## Verdict

Task 2 delivers the meter, picker, sheet, usage rules, and strip fit as planned, and the screenshots match the wireframes within the plan's stated differences. F1 is a small threshold mismatch at the edge of the warning bands. F2 explains the flaky completion test: a pre-existing deferred caret move in `useCommandMenu.ts`, fixed in the composer, not the test.
