# Composer redesign, task 3: mode chip and model picker

## Scope and coverage

Reviewed the staged change for task 3 of `.agents/plans/2026-12-10-006-composer-redesign.md` against the plan's task 3 section, its Decisions ("Pickers", "The harness icon stays", "⌘⇧M"), Check your assumptions 4, and the brief `.agents/briefs/composer-redesign.md`. Code: `SettingsControl.tsx`, `SettingsControl.module.css`, `Menu.tsx`, `Menu.module.css`, `Picker.tsx`, `Picker.module.css`, `Sheet.tsx`, `Sheet.module.css`, `SegmentedControl.tsx`, `SegmentedControl.module.css`, `settings.ts`, `tokens.css`, with their callers and dependencies (`Composer.tsx`, `Meter.tsx`, `Meter.module.css`, `Popover.tsx`, `useStripFit.ts`, `stripFit.ts`) and the changed Vitest and Playwright cases in `settings.test.ts`, `controls.spec.ts`, and `drafts.spec.ts`. Tasks 1 and 2 are outside the scope.

Screenshots: `strip`, `mode-list`, and `model-picker` in `.state/composer-task3/desktop/` and `.state/composer-task3/phone/`, compared with [D8, D9; A], [D16; P5's sheet], and [D15; D]. The model picker matches D15 and frame D: search focused, a heading per harness, a check on the current model, and "Effort · Opus 5.5" over segments with the chosen one inverted. The mode list matches D16 less the descriptions and the inverted chip, which Check your assumptions 4 removes. The phone strip matches frame A. The desktop strip differs from the main drawing in two ways the plan does not account for (F2, F3).

As requested, no finding is fixed. Each one's fix label says whether its fix is simple or complex.

### The narrow-strip test change

The change removes the cause of the nondeterminism. The old step did not test a state on a boundary. It expected a state that does not exist at that width, and it passed only when it read the strip before the strip re-fitted.

At 701 px with the sidebar at 300, the intermediate state needs 349.7 px and the strip has 343.3 px, so the steady fit there is `no-percent`. The trace shows this: two ArrowRight presses take the sidebar from 280 to 300, `toBeHidden(effort)` passes, and `toBeVisible(percent)` then reads hidden 14 times in 5 s. The test was nondeterministic because the fit lags the keypress. The loop exits as soon as `aria-valuenow` reads 300, which the key handler's commit sets at once. `useStripFit` re-fits only from a `ResizeObserver` callback after the next layout, and its `setFit` renders in a later task. The threshold is crossed on the second press, near 293.6. A run whose two assertions sampled the strip inside that window saw the stale `no-effort` fit and passed, and one that sampled later failed. Neither result depended on the strip's real behavior.

At the default 280 sidebar the strip has 363.3 px. That is 13.6 px above the intermediate state's 349.7 px and short of the full strip by the effort's width, so `no-effort` is the steady state there and not a boundary. Every assertion in the test now waits for the steady state of its width. A stale read can only show the earlier state, which the retrying assertion waits out. The test still reaches all three fits and the restore. The added comment is F4.

Gaps:

- Desktop Chrome and desktop Safari were not driven with a real ⌘⇧M; see F1.
- The phone sheets were not checked in the iOS Simulator. The review relies on the work log's Safari run.

## Summary

| ID | Severity | Category   | Fix              | Title                                                               |
| -- | -------- | ---------- | ---------------- | ------------------------------------------------------------------- |
| F1 | Medium   | Intent     | Open · simple    | ⌘⇧M not confirmed in desktop Chrome, which lists it as its own      |
| F2 | Low      | Intent     | Open · complex   | Desktop model label sits by the chip, not beside the meter          |
| F3 | Low      | Intent     | Open · simple    | Desktop model label lost the chevron the drawing shows              |
| F4 | Low      | Comments   | Open · simple    | Narrow-strip test comment narrates the change                       |
| F5 | Low      | API design | Open · simple    | `Menu` accepts `className` in its picker form and drops it          |

## F1. ⌘⇧M not confirmed in desktop Chrome, which lists it as its own

Medium · Intent · Open · simple · `cmd/ox/web/src/SettingsControl.tsx:45`

The plan's Decision reads: "Task 3 confirms that Chromium and Safari deliver it to the page; if a browser keeps the chord, the task stops and reports instead of choosing another key." The work log's evidence is a Playwright run in headless Chromium and WebKit, and `axe key-combo` in Safari on the iOS Simulator. Headless Chromium has no browser window, menus, or profile button, so it cannot show whether desktop Chrome keeps the chord. Google's Chrome shortcut list gives ⌘⇧M on the Mac, and Ctrl+Shift+M elsewhere, as Chrome's own shortcut for the profile menu ("Log in as a different user, browse as a Guest"). Desktop Safari on macOS was not checked either.

If Chrome keeps the chord, Chrome users on the desktop press ⌘⇧M and get Chrome's profile menu, not the model picker. The plan reserves that outcome for the user to decide.

### Evidence

`.agents/work/2026-12-10-006-composer-redesign.md`, task 3 "Manual verification": the only checks are `npx playwright test … --grep 'selects one catalog setting'` and the Simulator run. Chrome shortcut list: [support.google.com/chrome/answer/157179](https://support.google.com/chrome/answer/157179).

### Fix

Simple. Press ⌘⇧M with the box focused in desktop Chrome and desktop Safari. If either keeps the chord, stop and report to the user, as the Decision requires. If both deliver it, record the result in the work log.

## F2. Desktop model label sits by the chip, not beside the meter

Low · Intent · Open · complex · `cmd/ox/web/src/SettingsControl.module.css:1`, `cmd/ox/web/src/Meter.module.css:1`

On the desktop the strip's main drawing [8, 9, 10] and every desktop strip in D18–D25 place the mode chip at the start, then a flexible gap, then "Opus 5.5 High" beside the meter at the end (`desktop.html:210–212`, and `<span class="grow">` before the model in each `mstrip`). In `.state/composer-task3/desktop/strip.png` the model label follows the chip directly at the start, and only the meter is pushed to the end (`Meter.module.css:1`, `margin-inline-start: auto`). The phone's frame A draws the model beside the chip, as built. The plan's "The model label follows" does not choose between the two, and the screenshot was to be compared with A and D.

### Fix

Complex. The flexible gap has to fall between the chip and the model label, but both sit in one `.control` element. `useStripFit` sums the widths of the strip's children (`useStripFit.ts:17`), so growing `.control` to push the label right would count the free space as content and drop the effort at every width. The fix moves the gap to that boundary and keeps the measurement to the parts' own widths, for example by rendering the chip and the model button as separate strip children, or by measuring the trigger's content instead of `.control`.

## F3. Desktop model label lost the chevron the drawing shows

Low · Intent · Open · simple · `cmd/ox/web/src/SettingsControl.tsx:97`

The desktop main drawing [9] shows the model control as "Opus 5.5 High ˅" (`desktop.html:212`, `#i-chev` after the effort). The Decision reads "The harness icon stays on the model label. The strip's label is otherwise as drawn." The previous model button drew `ChevronDown` when not pending. The change removed it, and the desktop `strip.png` shows "Opus 5.5 High" with no chevron. The phone's frame A draws the model without one, so the difference is the desktop's alone.

### Fix

Simple. Render `ChevronDown` after the effort on the desktop, with the spinner taking its place while pending as before. Include the chevron in the strip-fit measurement, which it is as a child of the trigger.

## F4. Narrow-strip test comment narrates the change

Low · Comments · Open · simple · `cmd/ox/web/tests/controls.spec.ts:433`

`// With the named mode chip, only the effort drops at the default sidebar width.` describes the test against its previous form, which needed a wider sidebar before the chip existed. It also restates the two assertions that follow it. `AGENTS.md` allows comments only for non-obvious reasons. The claim is a pixel calibration that the strip's later tasks will make stale without the comment failing.

### Fix

Simple. Delete the comment.

## F5. `Menu` accepts `className` in its picker form and drops it

Low · API design · Open · simple · `cmd/ox/web/src/Menu.tsx:24`

`MenuProps` allows `className` with `layout`, but the `layout` branch (`Menu.tsx:92–100`) never applies it, so a caller's class is silently lost. No caller passes both today. `AGENTS.md` asks that illegal states be unrepresentable.

### Fix

Simple. Move `className` into the popover arm of the union (`{ at: Point | Element; layout?: never; className?: string } | { at: Element; layout: Layout; className?: never }`).

## Checks run

- Read `.state/composer-task3/strip-narrow-desktop-failure.zip`'s `test.trace`. The sidebar steps 280 → 290 → 300, and `toBeVisible(percent)` reads hidden 14 times over 5 s at 300.
- Compared the six screenshots with `desktop.png` and `phone.png`, and the strip markup in `desktop.html`.
- Searched Chrome's keyboard shortcut list for ⌘⇧M.
- Searched `src/` for the removed slider tokens and classes. Nothing references them.
- No tests rerun. The parent session runs lint and the full suite.

## Verdict

Not ready to commit as is. The model picker, mode list, effort segments, type-ahead, and sheets match the plan and the drawings, and the narrow-strip test change removes its cause of nondeterminism. F1 leaves a plan Decision unconfirmed and needs a real key press in desktop Chrome and Safari before ⌘⇧M ships. F2 and F3 are desktop strip differences from the drawing. F4 and F5 are small cleanups.
