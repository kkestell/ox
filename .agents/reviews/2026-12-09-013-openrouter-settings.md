# OpenRouter settings review

## Scope and coverage

Reviewed the staged implementation against `.agents/plans/2026-12-09-010-openrouter-settings.md`, Milestone 6 and the recorded user decisions to stack the key field and share the bordered header button treatment. Traced the dialog, RPC and store ownership through connection changes, daemon key methods, both layouts, the other modal callers, and the scene actions. Checked the relevant state, layout and dialog rules in `docs/dev/architecture.md`.

Gaps:

- Read and removal refusals and obsolete replies after a connection replacement are covered at the calls layer, not exercised against the browser's real stream.
- No live credential operations or visual comparisons in review; the work log records the visual verification, and scene parity belongs to milestone closure.

## Summary

| ID | Severity | Category | Fix   | Title                                  |
| -- | -------- | -------- | ----- | -------------------------------------- |
| F1 | Low      | Testing  | Fixed | Saved-key test repeats the save flow   |
| F2 | Low      | Testing  | Fixed | Pending removal is not checked in UI   |

## F1. Saved-key test repeats the save flow

Low · Testing · Fixed · `cmd/ox/web/tests/openrouter.spec.ts:75`

The save/remove flow already closes Settings after saving and opens a new dialog that reads the saved key from the daemon. A separate seeded saved-key test opens the same state and repeats its checks, costing two additional browser setups without an additional behavior.

### Fix

Move the stored-key assertions to the existing reopening step, including absence of the field and Save button, and remove the separate test. This still verifies opening directly into the saved state, not simply the mutation response.

## F2. Pending removal is not checked in UI

Low · Testing · Fixed · `cmd/ox/web/tests/openrouter.spec.ts:82`

While the save flow holds its request and checks the unavailable action before acknowledgement, removal waited only for the final empty state. The unit test confirms the store disallows a second removal but cannot observe whether the UI disables Remove or retains the mask and permits dismissal while waiting.

### Fix

Gate the clear request within the existing save/remove browser case. Assert the mask remains visible, Remove is disabled, and Done remains enabled before releasing the request and checking the empty state.

## Checks run

- `make test-web` — lint and TypeScript passed, 222 Vitest cases passed, 150 Playwright cases passed with 16 layout-specific skips. No retries.
- `git diff HEAD --check` — clean.

## Verdict

Ready for milestone closure. F1 and F2 improve coverage without production changes. The implementation meets the recorded settings and header-button decisions.
