# Transcript stays put while scrolled up

## Scope and coverage

Uncommitted changes in the worktree on branch `transcript-stays-put`, against base `f47ec46` (`git merge-base origin/main HEAD`), checked against `agents/plans/2026-11-29-transcript-stays-put.md`. Reviewed `style.css`, `SessionView.tsx`, `sessionControl.ts`, both e2e specs, and the `docs/functional-requirements.md` diff. The "Following output" text matches the plan's Requirement changes word for word.

Gaps:

- The `/tmp/scrollprobe` live probe was not rerun. The anchor-off specs in `session.spec.ts` cover the same drift.
- WebKit and Safari were not checked.

## Summary

No findings.

Checked and found sound:

- `atBottom` is the only following fact. `measure()` sets it from geometry, and the observer and the Jump to bottom button both read it.
- `control.scroll` is `"bottom"` or an offset, so the old "zero means bottom" encoding is gone. The view restores it in `onSettled` before the observer's first callback.
- The observer is disconnected on cleanup. `toBottom` runs on send, on answering an approval or question, and on the Jump to bottom button.
- Dropping `column-reverse` and the `keepRowInPlace` compensation is consistent with the plan. Nothing else in `src` references the old negative offsets.

## Checks run

- `npm run lint` (biome and `tsc -p e2e`): passes, with 21 warnings that the change does not add (descending-specificity notices in CSS).
- `npx playwright test e2e/session.spec.ts e2e/workspace.spec.ts -g "scroll|follow|Jump|Thinking|composer|split|bottom"`: 35 passed. This covers the new anchor-off specs, the composer resize spec, the split spec at a positive offset, and the Thinking row spec with the Jump to bottom assertions.
- Not rerun: the full `make e2e` and `make test`. The implementer reported them as run.

## Verdict

Ready to commit.
