# Design tokens and the raw-value lint rule

## Scope and coverage

Reviewed the staged client configuration, token and base styles, plugin rules,
plugin tests, entry point, and styling architecture note against the
[plan](../plans/2026-12-08-002-tokens-and-lint.md), its
[work log](../work/2026-12-08-002-tokens-and-lint.md), `AGENTS.md`, and the
foundation milestone's design system requirements. Checked the Biome plugins
through the actual client configuration and traced the CSS imports through
Vite.

Gaps:

- The review did not repeat the visual comparison. The work log records that
  the desktop light and dark comparisons matched the reference background and
  text colors.
- Shared components, connection indication, layout, and empty states belong
  to later tasks.

## Summary

| ID | Severity | Category    | Fix   | Title                                      |
| -- | -------- | ----------- | ----- | ------------------------------------------ |
| F1 | Medium   | Correctness | Fixed | Incorrect handling of inline style numbers |

## F1. Incorrect handling of inline style numbers

Medium · Correctness · Fixed · `cmd/ox/web/lint/raw-style.grit:6–14`

A literal negative or explicitly positive number in a React style, such as
`top: -8`, is a unary expression rather than a number literal node. It escapes
the rule entirely. Conversely, the exception patterns only accept a numeric
`0` or an unsigned percentage string, disallowing ordinary permitted values
such as `"-50%"`, `"0px"`, and `0.0`.

### Evidence

Ran `npx --no-install biome lint --reporter=github --config-path=<web dir>
<tmp>` on a TSX file containing the following style:

```tsx
style={{ top: -8, right: +8, left: "-50%", bottom: "0px", margin: 0, width: "50%", height: 0.0 }}
```

Biome reported plugin diagnostics for `"-50%"`, `"0px"`, and `0.0`, and none
for `-8` or `+8`. The rule must refuse raw lengths while allowing zero and
percentages.

### Fix

Match signed numeric literals and allow signed percentages and ordinary zero
spellings. Extend the existing inline-style test's expected diagnostic set to
exercise both the previously missed lengths and the allowed forms
(`cmd/ox/web/lint/raw-values.test.ts:63–70`).

## Checks run

- Focused `npx --no-install biome lint --reporter=github
  --config-path=<web dir> <tmp>` probes — plugin diagnostics confirmed F1;
  CSS lengths in calculations, custom properties, and media queries, nested
  named colors, and allowed hairline borders behaved as planned.
- In a detached base worktree, `npx --no-install vitest run --include
  'lint/**/*.test.ts'` — failed to start because Vitest does not support
  `--include`. Copied the staged test and its test discovery configuration into
  a fresh detached base worktree, leaving the original Biome configuration in
  place, and ran `npx --no-install vitest run lint/raw-values.test.ts` — both
  new tests failed on the expected empty plugin diagnostic sets. Removed both
  detached worktrees.
- `npx --no-install vitest run lint/raw-values.test.ts` — both tests passed
  with the fix.
- `make test-web` — Biome and TypeScript passed; 16 unit tests and both
  desktop and phone Playwright tests passed.
- `make build-web` — passed (the test setup had already built the client).

## Verdict

The token scales and base styles implement the plan. F1 is fixed and the web
checks pass. No product decisions are needed.
