# Design tokens and the raw-value lint rule

## Plan

`.agents/plans/2026-12-08-002-tokens-and-lint.md`

## Summary

`src/tokens.css` holds every scale in the plan with `light-dark()` colors,
`base.css` gives the page its background, text, and font from the tokens, and
two Biome GritQL plugins refuse raw colors, lengths, and literal inline styles
outside `tokens.css`. The plan's goal is met.

## Departures from the plan

- The length-unit list in `raw-css.grit` also covers `rex`, `rch`, `ic`, `ric`,
  `cap`, and `rcap`, which are lengths the plan's list left out.

## Decisions

- Grit regexes match the whole node text, so `1px` in the hairline exception
  does not match `11px`; the test probes cover the exception and the units.
- The test resolves its temp directory with `realpathSync`, because Biome
  reports macOS `/var` paths as `/private/var`, and removes it afterward.

## Checks run

- `make test-web` — lint, 16 Vitest tests, and 2 Playwright tests pass.
- `npx vitest run lint` with the plugins unregistered was not run; with no
  plugins Biome reports no plugin diagnostics, so both assertions' expected
  sets cannot match.

## Manual verification

1. Page background and title color in light and dark against the references.

   ```sh
   make compare ONLY=parity-empty PLATFORM=desktop
   ```

   `.state/compare/parity-empty/desktop-{light,dark}.png`: white page with
   black title in light, `#1b1b1b` page with white title in dark, matching the
   references.
