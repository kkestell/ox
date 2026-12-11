# Composer redesign, task 4: queue

## Scope and coverage

Reviewed the staged change for task 4 of `.agents/plans/2026-12-10-006-composer-redesign.md` against the plan's task 4 section, its Decisions and Test plan, Check your assumptions 1 (queued rows have edit and remove, with no Steer now), and the brief `.agents/briefs/composer-redesign.md`. Code: `FollowUps.tsx`, `Composer.tsx`, `SessionDetail.tsx`, `composer.ts`, `Composer.module.css`, and `tokens.css`, with their callers and dependencies (`useComposerKeys.ts`, `Button.tsx`), and the changed cases in `composer.test.ts` and `composer.spec.ts`. Tasks 1–3 are outside the scope.

As requested, no finding is fixed. Each one's fix label says whether its fix is simple or complex.

### Screenshots against the wireframes

- `desktop/queue.png` against D1: matches. Header "Queued · 2 · each sends as its own turn when this one ends", numbered rows with text, image count, pencil, and ×. Steer now is absent, per Check your assumptions 1.
- `desktop/queue-editing.png` against D21: matches. The row becomes the editor in place, with "esc" before **Cancel** and "↵" before **Save**. The editor's `+` and the text field's border are today's editor, which the plan keeps. D21's header reads only "Queued · 2"; the plan's header text is explicit for the desktop, so this is not a difference.
- `desktop/queue-collapsed.png` against D1's note: matches "Queued · 4 ›".
- `phone/queue.png` against frame C (P10): matches less Steer, per Check your assumptions 1. The phone rows carry numbers, which frame C does not draw; the plan gives every row its number.
- `phone/queue-editing.png`: no phone frame draws the editor; the plan names none. It follows the desktop editor without the key hints, as the plan says.
- `phone/queue-collapsed.png`: no phone frame draws it; it matches D1's note.

No difference the plan does not account for.

### Tap to edit on the phone

Drawn, not added. P10's annotation reads "Tap a row's text to edit it in place; × removes." P11 is Steer, which Check your assumptions 1 removes.

No conflict found with scrolling or selecting. The phone row's text is the content of a button (`FollowUps.tsx:42–50`), the same structure as the shipped row, which was one button spanning the text and opened the row menu on tap and long press (`git show HEAD:cmd/ox/web/src/FollowUps.tsx`, `Row`). The gesture surface is unchanged except that long press no longer opens a menu. Queued text was never selectable on the phone; after the tap the editor's text field is, so selecting and copying a queued message still works. The list scrolls only past about seven expanded rows on the phone (`--queue-list-max-height` is 8 × 44 px). A scroll gesture in Safari was not driven in this review.

Gaps:

- No Simulator run; the review relies on the work log's Safari check for the tap.

## Summary

| ID | Severity | Category    | Fix           | Title                                           |
| -- | -------- | ----------- | ------------- | ----------------------------------------------- |
| F1 | Medium   | Correctness | Open · simple | Closing a queued-row edit leaves focus nowhere  |
| F2 | Low      | Testing     | Open · simple | `editLastOnUp`'s conditions have no Vitest case |

## F1. Closing a queued-row edit leaves focus nowhere

Medium · Correctness · Open · simple · `cmd/ox/web/src/FollowUps.tsx:178`, `cmd/ox/web/src/FollowUps.tsx:249`

↑ in an empty box opens the last row's editor and moves focus into it (`open`, line 183). Escape or Save then unmounts the editor (`close={() => setEditing(undefined)}`, line 249; `setEditing(undefined)` after a save, line 207) while its text field holds focus, so focus falls to the document body. Nothing returns it: the only other `focus()` calls in the composer are in `Composer.tsx:98` (submit) and `FollowUps.tsx:183`.

D28 draws ↑ and Escape as a keyboard round trip from the box: ↑ edits the last queued message, Escape cancels the edit. After the round trip the next characters the user types go nowhere until they click the box. The same holds after the pencil on the desktop, whose button loses focus to the body when the editor closes.

### Evidence

Traced: `Editor` is rendered only while `editing === row.message_id` (line 243); clearing `editing` removes the focused `<textarea>`. `composer.spec.ts` presses Escape in the editor and then clicks the toggle, so it never observes focus after the close.

### Fix

Simple. In `open`, keep the element that had focus; when the editor closes by Cancel, Escape, or a successful Save, focus that element again if it is still in the document. Assert in `composer.spec.ts`, after the ↑ and Escape step, that the message box is focused.

## F2. `editLastOnUp`'s conditions have no Vitest case

Low · Testing · Open · simple · `cmd/ox/web/src/composer.ts:50`

`editLastOnUp` decides when ↑ opens the last row: no modifier, not composing, the command menu closed, and no text, images, or images being read. `AGENTS.md` and the plan's Test plan put a rule in `composer.ts` under Vitest. `composer.spec.ts` reaches only the empty and text cases, so an images-only draft, an open command menu, a modifier, and composition are untested.

### Fix

Simple. Add a table case to `composer.test.ts` for `editLastOnUp`: empty draft true; text, images, reading, open menu, ⇧/⌥/⌃/⌘, and composing each false.

## Checks run

- Read the staged diff, `FollowUps.tsx` in full, the relevant part of `Composer.tsx`, `useComposerKeys.ts`, and the shipped `FollowUps.tsx` at `HEAD`.
- Compared the six screenshots in `.state/composer-task4/{desktop,phone}/` with D1, D21, D1's note, and frame C with P10 and P11.
- No tests rerun. The parent session runs lint and the full suite.

## Verdict

Ready to commit once F1 is fixed. The queue matches the plan and the drawings: header, numbered rows with edit and remove, collapse past three, ↑ from an empty box, Escape cancelling without stopping the turn, and tap to edit on the phone as P10 draws it. F1 leaves the keyboard round trip that ↑ starts without a place to return to. F2 is a missing unit case for the new rule.
