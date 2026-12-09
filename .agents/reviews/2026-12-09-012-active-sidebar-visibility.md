# Active sidebar visibility review

## Scope and coverage

Reviewed the staged sidebar model, renderer, unit and browser tests, and milestone requirement change against `.agents/plans/2026-12-09-009-active-sidebar-visibility.md`, the web client architecture, and `AGENTS.md`. Traced listing changes in the store, the archive subtree invariant in the server, and the sidebar's callers. No separate brief.

The model distinguishes eligibility from collapse visibility, retaining priority ancestor paths without changing expansion state. Group membership and toggle availability are determined before collapse, and the renderer consumes only visible rows and drafts. Notifications replace listing references, so changes in unread, running, parked, archived, and pinned state recompute the projection without additional state management. Workspaces and Archived retain their previous rendered behavior.

Coverage is limited to the changed behavior and its dependencies. Did not repeat the work stage's visual verification or run live harnesses; the work log records desktop, phone, and iOS checks and the full web suite.

## Summary

No findings.

## Checks run

- `git diff --cached --check` — clean.
- `cd cmd/ox/web && npx vitest run src/sidebar.test.ts` — 13 passed.
- `cd cmd/ox/web && npx playwright test tests/sidebar.spec.ts --output ../../../.state/active-sidebar/review/playwright` — 36 passed across desktop and phone, no retries.
- Reviewed the work stage's logs: 220 unit tests passed; 146 browser tests passed with 16 layout-specific skips. Lint and docs formatting passed at the work stage.

## Verdict

The staged change implements the plan and retains the ordinary sidebar rules. No fixes are needed.
