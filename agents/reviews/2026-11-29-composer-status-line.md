# Composer status line

## Scope and coverage

Uncommitted changes on `composer-status-line`, base `git merge-base origin/main HEAD`: `App.tsx`, `Composer.tsx`, `NewSessionView.tsx`, `SessionView.tsx`, `TabArea.tsx`, `Usage.tsx`, `style.css`, `e2e/session.spec.ts`, and the "Subscription usage" and "Changes view" edits in `docs/functional-requirements.md`. There is no plan; the brief from the parent session (the design the user settled live) stands in for it. Open `bug` issues (#33, #108, #118, #236, #237, #244) do not touch this code.

Checks: `make test` and the full `make e2e` (262 passed) were reported by the implementer. I re-ran `style.test.mjs` (pass) and `npm run lint` (no errors; the specificity warnings are not from this change).

Gaps:

- Appearance (borders, alignment, container-query breakpoints, the approval card beside the full-width border) and the phone keyboard were not judged; the user does that.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                  |
| -- | -------- | ------------- | -------- | ------ | ------------------------------------------------------ |
| F1 | Low      | Documentation | Fix      | Open   | Branch spec names say "above" the composer             |
| F2 | Low      | Correctness   | Rejected | —      | Branch button takes focus from the prompt              |
| F3 | Low      | Testing       | Rejected | —      | One-line spec compares bounding-box midpoints          |

## F1. Branch spec names say "above" the composer

Low · Documentation · Fix · `cmd/ox/web/e2e/session.spec.ts:1726`

The branch now sits in the status line below the composer's box. Three spec names still say "above": line 1726, 1749 ("clicking the branch above the composer opens Changes"), and 1762. The requirement text says "Under the composer".

### Evidence

`grep -n "above its composer\|above the composer" e2e src docs` lists only these three.

### Fix

Rename the three specs to "below"/"under the composer". No behavior change.

## F2. Branch button takes focus from the prompt

Low · Correctness · Rejected · `cmd/ox/web/src/Composer.tsx:20`

The branch button lies outside the box, so `keepPromptFocus` does not cover it. On a phone with the keyboard up, pressing it blurs the prompt and `--bottom-inset` returns, which moves the composer up. Rejected: the settings and pickers already take focus as usual by the brief's decision and share the effect; it reproduces only on a phone with a home indicator, which was not checked, and the user judges phone behavior.

## F3. One-line spec compares bounding-box midpoints

Low · Testing · Rejected · `cmd/ox/web/e2e/session.spec.ts:507`

"the composer's settings stay on one line beside Send" compares vertical midpoints, which `cmd/ox/web/AGENTS.md` bars for alignment. Rejected: the replaced spec compared `y` the same way, and one line versus wrapping is the behavior it guards (a long model name must not push Send off the row), which the geometry exception covers.

## Checked and sound

- `PromptBox`'s form holds only the thumbnails and prompt. `sendOnEnter` uses `form.requestSubmit()` on it, Send submits by `form` id, and `create` and `send` read the same form. "Enter in the new-session settings sends nothing" covers the settings case.
- `keepPromptFocus`: icon buttons (attach, remove image, Send, Stop, Jump to bottom) and bare box areas keep focus. Selects, the effort slider, and the model picker's popover content take focus.
- `Usage` renders each window once with no hidden rows, shortest first. The container queries drop percent, then time left. Specs cover order, 520px and 390px widths, and reload. No `.narrow` or popover CSS remains.
- The requirements diff matches the brief: the branch and totals open Changes under the composer, and usage shows every window with the time left where the composer is wide enough.
- `style.test.mjs` passes, so the new container-query lengths and tokens are within the allowed literals.

## Verification round 1

Checked the working tree after the rename. F1: Resolved; the three specs at `session.spec.ts:1726`, `1749`, and `1762` say "under". The only other change since the review is those names, so there are no new findings. F2 and F3 stay Rejected. No checks were re-run, since a spec title cannot change a result.
