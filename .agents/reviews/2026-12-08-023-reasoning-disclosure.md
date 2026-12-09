# Reasoning rows and the shared disclosure

## Scope and coverage

Reviewed the staged implementation, tests, and architecture documentation against
[the plan](../plans/2026-12-08-016-reasoning-disclosure.md), milestone 3's row
requirements, and milestone 1's reconnect guarantee. Traced the history and live
update paths through the server's history compaction, harness delta producers,
client store, transcript projection, open-state owner, Markdown renderer, and
controlled disclosure. No separate brief governs this change.

The review does not cover later transcript features (tools, following, or long
list policy). Full scene comparisons are reserved for the milestone closing check.
The Safari Simulator interaction was performed during implementation; this review
inspected its screenshots rather than driving the simulator again.

## Summary

No findings.

## Checks run

- Created a detached worktree at the base revision, installed its dependencies
  with `npm ci`, and applied only the changed tests. `npx tsc` rejected the new
  reasoning delta's `text` field against the old protocol type, confirming the
  unit test depends on the changed interface. The two changed Playwright cases
  failed on both projects: the new reasoning interaction could not find the short
  thought, and the reconnect case could not find the reasoning toggle. Removed
  the detached worktree afterward.
- `cd cmd/ox/web && npm run lint` — passed.
- `cd cmd/ox/web && npx vitest run` — 72 passed.
- `cd cmd/ox/web && npx playwright test` — 74 passed, 10 existing skips.
- Inspected the desktop and phone closed/open screenshots and the Simulator
  Safari open screenshot in `.state/reasoning-disclosure/`. The full Markdown
  replaces the summary, the toggle remains beside the document's start, and the
  keyboard focus affordance is visible in the keyboard-open screenshots.

## Verdict

The implementation meets the planned behavior. The new tests detect the absence
of reasoning support on the base revision, and all web-client checks pass on the
reviewed changes. No fixes or product decisions are needed.
