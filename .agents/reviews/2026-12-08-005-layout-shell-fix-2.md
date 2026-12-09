# Desktop detail header surface and separator

## Scope and coverage

Reviewed only the staged desktop detail header surface and separator rules in
`cmd/ox/web/src/DesktopLayout.module.css:37–40` and their tokens in
`cmd/ox/web/src/tokens.css:10,19–21`, against `AGENTS.md`, the
[layout shell plan](../plans/2026-12-08-003-layout-shell.md), and its
[work log](../work/2026-12-08-003-layout-shell.md). The earlier
[layout shell review](2026-12-08-003-layout-shell.md) and
[phone background review](2026-12-08-004-layout-shell-fix.md) cover the
rest of the staged change.

The header uses the existing surface token, white in light and `#222` in
dark, over the desktop background (`tokens.css:8,10`). Its separate
separator token retains the light hairline color and makes it transparent in
dark, matching the raised band in the desktop dark reference. The rule
keeps the header dimensions unchanged. The resize handle still uses the
ordinary separator token (`ResizeHandle.module.css:6`), which remains visible
in both schemes. No other element consumes either header token. All colors
are defined in the single tokens file with both scheme values; the 1px
border is the allowed hairline, and the distinct separator token represents
an actual difference rather than duplicating an existing token's behavior.

Gaps:

- Inspected the existing light and dark reference images; did not capture new
  screenshots or repeat the previous visual comparisons.
- The fix adds no tests. Existing tests for the staged layout change were
  not re-reviewed against the base revision.

## Summary

No findings.

## Checks run

- `git diff --cached -- cmd/ox/web/src/tokens.css cmd/ox/web/src/DesktopLayout.module.css`
  — confirmed the scoped changes and the single source for their colors.
- `rg -n -- 'color-(header|separator|background)|color-scheme|prefers-color-scheme' cmd/ox/web/src`
  — traced all token consumers and confirmed that the ordinary separator
  and phone background are unaffected.
- Inspected `docs/dev/web-ui/reference/parity-empty/desktop-dark.png` and
  `desktop-light.png` — the dark raised band without a light line and the
  white header with a hairline agree with the fix.
- `make test-web` — passed: Biome and TypeScript, 21 unit tests, and five
  Playwright tests (three skipped as desktop-only scenarios in the phone
  project).
- `git diff --cached --check -- .agents/reviews/2026-12-08-005-layout-shell-fix-2.md`
  — passed.

## Verdict

The fix implements the required header contrast in both schemes without
altering the other separators. No further changes or product decisions are
needed.
