# Desktop Files button availability

## Scope and coverage

Reviewed only the Files button visibility and enabled-state fix in
`cmd/ox/web/src/DesktopLayout.tsx` and its regression assertions in
`cmd/ox/web/tests/navigation.spec.ts`, against `AGENTS.md` and the
`docs/dev/web-ui/reference/parity-empty/desktop-light.png` reference. The
[navigation plan](../plans/2026-12-08-004-navigation.md) provides context;
the reference settles that Files remains visible when no session is selected.
There is no brief. The [navigation review](2026-12-08-006-navigation.md)
covers the rest of the staged change.

`App.tsx:15,32` derives `files` from the route's selected session.
`DesktopLayout.tsx:26,48–54` renders Files with `disabled={!files}` and
`aria-pressed={inspectorShown}`, so it is unpressed when selection is absent
regardless of the inspector's retained state. `Button.tsx` forwards the
attribute to a native button, whose disabled color comes from
`Button.module.css:44–46` and the shared token in `tokens.css:16`. Disabled
buttons cannot activate the toggle. The test at `navigation.spec.ts:67–77`
checks the disabled button without a selection and its enabled, initially
closed state after selecting a session. No other test reaches that transition.

Gaps:

- Inspected the existing desktop light reference; did not repeat visual
  comparisons.
- Did not re-review the rest of the staged navigation change.

## Summary

No findings.

## Checks run

- Inspected the staged diff, the reference image, and the Files prop, button,
  disabled style, and test — confirmed the required state and use of the
  shared native button and token.
- Detached `HEAD` worktree (`9d5d1db`): applied the staged web changes and
  restored the pre-fix conditional rendering of Files in that worktree only.
  Ran `npx --no-install playwright test navigation.spec.ts --project=desktop
  --grep 'enables Files only' --timeout=10000 --reporter=line` — one expected
  failure at the disabled assertion (`navigation.spec.ts:70`), because Files
  is absent in the pre-fix layout. Removed the detached worktree afterwards.
- `make test-web` — passed: Biome, TypeScript, 27 Vitest tests, and 18
  Playwright tests (10 other-layout skips), including the changed regression
  test.
- `git diff --check` and `git diff --cached --check` — passed.

## Verdict

The desktop Files button remains visible and disabled without a selected
session and enables when one is selected, as required. The regression test
fails with the previous rendering and passes with the fix. No further
changes or product decisions are needed.
