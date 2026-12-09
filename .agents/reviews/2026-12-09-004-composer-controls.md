# Composer controls review

## Scope and coverage

Reviewed the staged settings, command completion and usage/context status controls against `.agents/plans/2026-12-09-003-composer-controls.md`, milestone 4 and the related web-client architecture and protocol. Traced the selected load's snapshot and notification handling, configure operation lifetime and RPC parameters, command activation and focus behavior, status calculation, shared menu, attachments and approvals integration, and stand-in behavior. The other two reviews own approval and draft/attachment internals; grouping the draft model picker is the next task. Browser execution, screenshot comparisons and iOS Simulator verification are deferred to the orchestrator's integrated check. The two new browser regression cases have not run in this review.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Medium | Correctness | Fixed | A remote model change can strand an open Effort submenu |
| F2 | Medium | Correctness | Fixed | Ordinary Tab traversal leaves command completion active |

## F1. A remote model change can strand an open Effort submenu

Medium · Correctness · Fixed · `cmd/ox/web/src/SettingsControl.tsx:18–24, 48`

A model with several effort choices permits the Effort submenu to open. Another client can select a model with no efforts or only one while that submenu is open. The new choices are not valid selectable choices under the catalog rules, but the submenu remains visible, either empty or showing a button whose selection silently does nothing.

### Evidence

`store.apply` replaces the selected load's configuration on `session/configured`, and `settingMenus` recomputes the offered efforts and field eligibility from the chosen model. Previously `SettingsControl` checked only the overall view's enabled state and the detail's active state when determining the lifetime of the submenu. `canChoose` already refused the now-disabled field. Thus the submenu remained visible while the rule forbade every selection it could offer.

### Fix

Derive the open-menu eligibility from the current field as well as its parent view. Close and unmount a submenu if that field becomes disabled. Extend the restricted-catalog browser case to open the Effort submenu on a many-effort model, apply a remote configuration notification to a no-effort model, and check that the submenu disappears and the root Effort choice is disabled.

## F2. Ordinary Tab traversal leaves command completion active

Medium · Correctness · Fixed · `cmd/ox/web/src/useCommandMenu.ts:59–65`

A user can type a slash token that matches no built-in commands while a skills read is outstanding or has failed. Tab then moves focus away from the editor, but completion stays active. An outstanding result can open the command list after focus has moved, or a failed read's error-only list can remain visible. Shift+Tab likewise moves focus away while a command is selected.

### Evidence

The command hook returned before its key switch when there was no selected command or when Shift was held. It left the edit eligible, so neither the skills request cleanup nor the menu's dismissal occurred. The composer dismisses on outside pointer interaction, not ordinary keyboard traversal. The hook's dismissal rule already defines the necessary behavior: suppress completion until the edit changes again.

### Fix

When eligible Tab traversal does not accept an option (no selection or Shift+Tab), dismiss the current completion and leave the key's default focus navigation untouched. Retain ordinary Tab acceptance of a selected option and the composition guard. Add a browser case for a failed skills read, verifying built-ins are still usable, moving to an unmatched token, tabbing away, observing dismissal, and completing a built-in after another edit.

## Checks run

- `cd cmd/ox/web && npx vitest run src/settings.test.ts src/commands.test.ts src/usage.test.ts src/store.test.ts src/calls.test.ts src/connection.test.ts` — six files, 36 tests passed; `.state/controls/review-unit.log`.
- `npx biome check --write src/SettingsControl.tsx src/useCommandMenu.ts tests/controls.spec.ts` — passed, formatted one file.
- `git diff --cached --check` over the three modified files — passed.

## Verdict

The settings, slash completion and status controls implement the planned behavior. F1 and F2 close realistic menu lifetime gaps without changing the server or introducing new state. The integrated browser and visual checks remain with the orchestrator.
