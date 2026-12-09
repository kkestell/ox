# Composer closing visual polish review

## Scope and coverage

Reviewed the staged change described in `.agents/work/2026-12-09-008-composer-visual.md` against `.state/compare/4-composer.md-findings.md`, milestone 4's requirements and build decisions, and the composer and styling sections of `docs/dev/architecture.md`. Checked the modified components with their shared Button and Menu implementations, settings projection, form controls, and existing interaction tests. The live-session composer remains full-width; syntax colors, settings and command behavior, and later milestones are untouched. The muted unchecked marks and compact reply pill are intentional reference treatments; the native controls retain their input semantics and the phone buttons and option labels retain their hit areas.

Gaps:

- Did not rerun the reference comparison or repeat the work stage's simulator visit; visual sign-off belongs to the user. The review's visual inspection used the work captures, existing reference comparisons, and fresh desktop and phone question captures.
- Focused interaction checks only; milestone integration runs separately.

## Summary

| ID | Severity | Category     | Fix   | Title                               |
| -- | -------- | ------------ | ----- | ----------------------------------- |
| F1 | Low      | Architecture | Fixed | Icon stroke weights bypass tokens   |

## F1. Icon stroke weights bypass tokens

Low · Architecture · Fixed · `cmd/ox/web/src/ApprovalCard.module.css:120`, `cmd/ox/web/src/Composer.module.css:98`

The new checked indicator and Send/Stop glyphs specify raw SVG stroke widths in their CSS modules. These are design values even though SVG measures them in unitless viewbox coordinates, and the raw-length lint does not identify them. They bypass the shared token scale for emphasis.

### Fix

Declare the bold and heavy icon stroke values in `tokens.css` and consume them in the two modules. Their rendered values are unchanged. Extend the existing questionnaire interaction test to verify Space selects a focused native radio and clicking the Other label selects its input, now that the native indicator is visually replaced.

## Checks run

- `make lint-web`: Biome and TypeScript passed (`.state/visual-fix/review-lint.log`).
- `npx playwright test tests/approvals.spec.ts --grep 'navigates questions'`: passed on desktop Chromium and phone WebKit, two tests (`.state/visual-fix/review-browser.log`). Inspected both `other.png` captures under `.state/visual-fix/review-playwright/` for the selected and unselected indicators, visible answer field, and action controls.
- `git diff --check` and `git diff --cached --check`: passed.

## Verdict

Ready for milestone sign-off. F1 is fixed without changing the approved appearance. No behavior regression or later-milestone work was confirmed.
