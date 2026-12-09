# Review: Group draft models by harness

## Scope and coverage

Reviewed the staged implementation and tests against `.agents/plans/2026-12-09-006-draft-model-picker.md`, milestone 4's Settings menu, and the architecture's composer, draft, and menu rules. Traced the selection through the store, persistence, command completion, and create/configure calls; checked the shared menu's positioning and keyboard navigation.

The review does not cover unrelated composer or daemon behavior. The work log records the short-viewport and iOS Simulator checks; I inspected the short-phone screenshot and the desktop and phone captures from the browser suite after the fix, but did not repeat the Simulator check for the nonvisual fix.

## Summary

| ID | Severity | Category   | Fix   | Title                                  |
| -- | -------- | ---------- | ----- | -------------------------------------- |
| F1 | Low      | Simplicity | Fixed | The control repeats selection validation |

## F1. The control repeats selection validation

Low · Simplicity · Fixed · `cmd/ox/web/src/SettingsControl.tsx:62`

The click handler tested `canChoose` against its rendered projection before invoking the owner. Both owners already validate the choice against the current state: `beginConfigure` constructs the session projection and `chooseDraftSetting` delegates to `chooseDraftSettings`, which constructs the draft projection. The extra UI check adds a redundant gate based on render-time state and does not protect either operation.

### Fix

The control forwards the typed selection directly. The store remains responsible for validating the current choice and refusing checked, disabled, or unavailable selections. Menu rendering and dismissal are unchanged.

## Checks run

- `cd cmd/ox/web && npm run lint` — passed.
- `cd cmd/ox/web && npx vitest run` — 210 passed.
- `cd cmd/ox/web && npx playwright test --output ../../../.state/draft-picker/review-playwright` — 131 passed, 11 platform-specific skips. No reruns.
- Inspected the grouped menu captures at desktop and phone widths from that run.
- `git diff --check` — passed.

Logs and captures are under `.state/draft-picker/`.

## Verdict

F1 is fixed. The staged implementation meets the plan: a draft selects a harness/model pair with compatible effort and persists it locally; an existing session still configures only models in its own harness. The menu is labelled, keyboard navigable, and scrollable. No remaining findings.
