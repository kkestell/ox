# Phone layout background token

## Scope and coverage

Reviewed only the staged `--color-background` phone override in
`cmd/ox/web/src/tokens.css:96` against `AGENTS.md`, the
[layout shell plan](../plans/2026-12-08-003-layout-shell.md), and its
[work log](../work/2026-12-08-003-layout-shell.md). The rest of the staged code
was covered by the [previous review](2026-12-08-003-layout-shell.md).

Traced the override through the layout selection and all background token
consumers. `layout.ts:9–26` selects phone at or below the breakpoint;
`App.tsx:9–13` renders that layout and sets the root attribute before paint.
The more specific phone selector at `tokens.css:95–96` overrides the dark
background from `#1b1b1b` to `#000` without changing either layout's light
background. All three consumers (`base.css:12`, `PhoneLayout.module.css:7`,
and `DesktopLayout.module.css:6`) continue to use the same token, so the
body and the mounted layout agree and desktop returns to the original color
when the viewport crosses back. The color values remain centralized in the
one tokens file as required.

Gaps:

- This review did not repeat the visual comparisons or iOS Simulator check
  recorded in the work log. The known live Safari toolbar tint behavior is
  outside the review scope.
- The fix adds no tests; the existing layout tests were not re-reviewed
  against the base revision.

## Summary

No findings.

## Checks run

- `git diff --cached -- cmd/ox/web/src/tokens.css` and
  `rg -n -- 'color-background|data-layout|dataset\.layout' cmd/ox/web/src` —
  confirmed the override and traced all references; no unrelated consumer or
  competing layout attribute writer.
- Inspected `docs/dev/web-ui/reference/iphone-sidebar/phone-dark.png` and
  `docs/dev/web-ui/reference/parity-empty/desktop-dark.png` — the phone's black
  background and desktop's dark gray background are consistent with the fix.
- `make test-web` — passed: Biome and TypeScript, 21 unit tests, and five
  Playwright tests (three skipped as desktop-only scenarios in the phone
  project).

## Verdict

The fix implements the required layout-specific background with the existing
layout token mechanism. No further changes or product decisions are needed.
