# Composer redesign, task 7: commands and skills

## Scope and coverage

Reviewed the staged task 7 changes at `ce45a012` against `.agents/plans/2026-12-10-006-composer-redesign.md`, its brief, D5/D13/D28 and P3/P25. Traced `skill/list`, editable-state gating and the submit path. Inspected targeted dark/light desktop and phone renderings and the worker's Safari keyboard-up/down evidence; no fresh Simulator or Home Screen run. Guides belong to task 9. No product code or tests changed in review.

## Summary

| ID | Severity | Category | Fix | Finding |
| --- | --- | --- | --- | --- |
| F1 | High | Correctness | Trivial · open | Holding Return to insert can send the command |
| F2 | Medium | Intent | Trivial · open | The button-opened list closes instead of filtering when the user types |
| F3 | Low | Correctness | Trivial · open | The chip fill paints over the textarea's text and selection |

## F1. Holding Return can send the command

High · Correctness · Trivial · `cmd/ox/web/src/useCommandMenu.ts:78–99`, `cmd/ox/web/src/Composer.tsx:218–229`.

In Chromium, typed `/cle` and held Return. The first keydown inserted `/clear `; the first repeat before keyup sent `session/send` with that text. The daemon treats it as a context reset. In phone WebKit, the repeat appended a newline. Insertion is not permission to send. Consume repeats of the Return used for completion; preserve a fresh Return and ordinary native multiline editing. Exercise the held-key sequence in the existing completion case.

## F2. The button-opened list cannot be filtered by typing its first letter

Medium · Intent · Trivial · `cmd/ox/web/src/useCommandMenu.ts:27–32,66–69`; `cmd/ox/web/tests/controls.spec.ts:273–281`.

From an empty box, tap `/` and type `ea`. Both engines close the list on `e` and leave `ea` as ordinary message text. The test presses Escape and enters `/EA` separately; the worker's Safari check also typed the slash. P3 avoids the symbol keyboard, and P25 says the list filters as the user types. Keep the empty-box button opening unfiltered, then treat the letters as the query instead of requiring another slash. A pick must replace that query, while the button's existing-draft path must still preserve the arguments. Extend the existing button interaction to cover this.

## F3. The chip fill paints over native selection

Low · Correctness · Trivial · `cmd/ox/web/src/Composer.module.css:233–260,267–272`.

The isolated mirror paints above its unstacked textarea sibling. Its translucent fill tints the command glyphs and selection, but not the arguments. In Chromium and WebKit, selecting characters 2–9 and making **only the chip fill** opaque hid the native letters and highlight; giving the textarea the higher local stacking order restored both. Put the fill behind the native field. Keep the icon, transparent mirror text and scroll synchronization. Before/after probes are `*-layer-probe.png` and `*-native-above.png` in the review evidence directory.

## Checks run

- Serial, no dev server, no retries: `make lint-web` passed; `npx vitest run` **285 passed**; `npx playwright test --retries=0` **204 passed, 22 skipped**. Logs: `.state/composer-task7/review/`.
- Restored draft Undo is a valid test, not a masked failure. In a bare textarea, typing `notes.md`, moving to offset 0, typing `/clear ` and undoing yielded `notes.md` in Chromium and empty text in WebKit. In the client, Undo after picking against the restored `notes.md` returned exactly `notes.md` in both. The browser owns grouping; the insertion is undoable.
- Both engines kept the caret at offset 22 after `/code-cleanup notes.md`; native selection deleted only the selected characters. A 70-line draft scrolled textarea and mirror together (914/914 desktop; 1355/1355 phone). Typed substring results, grouped arrows, no results, unsupported skills, and read failures were covered. Reserved collisions are removed at the source (`internal/server/methods.go:185`). The menu aligned with the box on desktop and phone; the worker's Safari captures show it above the keyboard with the input still reachable.

## Verdict

Do not commit as staged. Fix F1–F3; the clean suite does not cover the held Return, the button-then-type path, or the chip paint order.

## Resolution of findings

| ID | Status | Correction and evidence |
| --- | --- | --- |
| F1 | Fixed | `useCommandMenu.ts` remembers that Return completed an option. Repeat keydowns are consumed, including after the menu closes; the next fresh Return follows normal routing. The existing completion and Ur cases hold and release Return and assert draft values and the fresh send payload. |
| F2 | Fixed | `useCommandMenu.ts` distinguishes the empty-editor button query from the existing-draft prepend mode. The completion case types `ea` after opening with the button, verifies the filtered list, and picks `/clear ` without the query as arguments. The existing-draft and Undo checks remain. |
| F3 | Fixed | `Composer.module.css` isolates the editor and stacks its transparent native textarea above the mirror. Real selection and opaque-fill probes in both engines show the native glyphs and highlight above the chip. Native selection deletion and exact multiline scroll sync also passed. |

Targeted evidence is in `.state/composer-task7/fix/`: `verify.mjs` and `verify.log`; inspected dark/light `*-selection.png`, dark `*-opaque-probe.png`, desktop/phone `*-button-query.png`. Fresh iOS Safari on `Ox` exercised button → `ea` → skill → `notes.md` with the keyboard open; inspected `safari-query.png` and `safari-token.png`. No gallery rerun. See the task 7 fixes section of the work log for reproduction details.

Final corrected-build checks, once each and serially with the scene and relay stopped: `make lint-web` passed; `npx vitest run` **285 passed** in 27 files; full `npx playwright test --retries=0` **204 passed, 22 skipped** in 1.0 min. No failures or retries. Both extended cases passed on desktop and phone; all eight command completion project cases passed. Logs are in the fix evidence directory. All three findings are resolved; task 7 is ready for the parent's final diff check.
