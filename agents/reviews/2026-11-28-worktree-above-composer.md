# Review: show worktree above composer (#172)

## Scope and coverage

Base `origin/main` merge-base; uncommitted working tree on `worktree-above-composer`; plan `agents/plans/2026-11-28-worktree-above-composer.md`. Web client only, no children. The requirement text matches the plan's approved text word for word.

Gaps:

- `/ox-work`'s final response was not supplied; its Tests proved were not checked, and no spot-check removals were run beyond F1's.
- Usage display and the touch phone's real device were not seen (fake harness has no usage; Chromium touch emulation only).

## Summary

| ID | Severity | Category | Action | Status | Title                                          |
| -- | -------- | -------- | ------ | ------ | ---------------------------------------------- |
| F1 | Low      | Testing  | Fix    | Open   | No test observes the worktree path `title`     |

## F1. No test observes the worktree path `title`

Low · Testing · Fix · `cmd/ox/web/e2e/session.spec.ts:1718`

The plan's decision gives a worktree session's select the full worktree path as its `title`. The new test checks value and disabled state only; removing `title={props.session.worktree}` leaves every spec green.

### Evidence

Read of the spec against `SessionView.tsx`: no assertion on the Location select's description. The sibling test at `session.spec.ts:1708` asserts the heading's accessible description, not the select's.

### Action

In the new test, after the worktree assertions, add `await expect(location(page)).toHaveAccessibleDescription(new RegExp(`^${realpathSync(services.worktrees)}/`))`, as the sibling test does for the heading. If the select's description does not carry the title, assert via `toHaveAttribute("title", ...)` is not allowed; then move `title` to the `.select` wrapper and find it by text instead.

## Checks run

- Headless Chrome (throwaway Playwright spec, removed), desktop 1280 and phone 390 with touch, new-session view and worktree/local session views. Offsets from the composer box's left edge to the Location text and to the model picker icon are 13px and 13px+8px, equal to the offset of the paperclip glyph (box left + 13 + 8) on desktop and on the phone; the Location select, the picker, and the paperclip box share one left edge. The disabled select reads "Worktree" / "Local" at reduced opacity, legible and visibly inert; the row sits 8px above the box and the settings row 8px below. Phone screenshots caught the sidebar mid-slide, so the measurements, not the images, carry the phone result. The usage display was not rendered by the fake harness, so its right-edge alignment was not seen.
- `npm run lint`: no errors (20 warnings, specificity notes). `node --test style.test.mjs`: 5 pass.
- `npx playwright test session.spec.ts -g worktree`: 4 pass, including the new test.
- Not run: `make test` and full `make e2e` as a whole.

## Verdict

Ready to commit (F1 resolved): intent, requirement text, construction (location derived from `session.worktree`, no new state), and alignment hold.

## Verification 1

Checked the working tree after the fix. The new test now asserts the Location select's accessible description.

| ID | Status   | Evidence                                                                                  |
| -- | -------- | ----------------------------------------------------------------------------------------- |
| F1 | Resolved | The test passes; with `title` removed from the select it fails; the edit was reverted     |

No new findings; the only change since the review is the added assertion.

## Verification 2

Checked the working tree on top of commit 15235cf: the follow-up that makes a child of a worktree session read Worktree.

- `ox.worktree(session)` returns the session's own worktree, else the nearest ancestor's worktree whose root contains the session's directory (equal or beneath by path, trailing slash handled). It derives from the stored line, so no state is added and reconnects, parking, and a second page need no handling. The Location select and its `title` read it.
- Requirement sentence now reads "runs in a worktree or in the workspace directory", the text the user approved.
- The test creates a child of the worktree session and asserts value Worktree and the worktree path as description. It fails with the ancestor lookup disabled (`within` returning false) and passes with it. A first mutation of the `find` call broke the build and proved nothing; the `within` mutation was used instead. Mutations reverted.
- Playwright "above its composer" test passes; lint reports no errors.

| ID | Status   | Evidence                                                            |
| -- | -------- | ------------------------------------------------------------------- |
| F1 | Resolved | Verified in round 1                                                 |

No new findings. Not run: `make test`, full `make e2e`.

## Verdict (updated)

Ready to commit: F1 resolved; the follow-up has no findings.
