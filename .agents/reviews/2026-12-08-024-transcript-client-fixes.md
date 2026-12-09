# Transcript subscription and session lifecycle fixes

## Scope and coverage

Reviewed the staged client changes and architecture documentation against
[the six-item plan](../plans/2026-12-08-017-transcript-client-fixes.md), the
[work log](../work/2026-12-08-017-transcript-client-fixes.md), and the architecture's
connection, state, transcript, navigation, and unread rules. Checked the
protocol's listing and destroy contracts, and traced notifications through
batching, listing reduction, route replacement, session unloading, and notices.
Reviewed mark settlement across selection changes, the transcript subscription's
identity and lifetime, dialog dispatch and remounts, and the shared class join.
The scope also includes the approved stand-in daemon fix in
`scripts/screenshots.py` for the closed-stream notification race. No brief governs
this change.

The original review's file naming, module singletons, queue shifting, and
comment style observations are outside the user-approved scope. The source
review measured a queue-draining slowdown in Chromium at large burst sizes, but
did not establish that such bursts are a normal workload. None of these
observations warrants changing the plan here. Later transcript features are
not reviewed. The render probe and screenshots from implementation supply the
manual desktop and phone evidence; no phone layout changed.

## Summary

No findings.

## Checks run

- Created a detached worktree of `HEAD` (`ec59fafa`), installed its own
  dependencies with `npm ci`, and applied the staged test changes only.
  `npx vitest run src/connection.test.ts` failed the updated response-boundary
  case because the old implementation delivered the unknown notification; the
  other three cases passed.
- The new calls tests import `listingChanged`, which does not exist on the base
  revision. Removed only that import and its subscription from the temporary
  test copy to exercise the old behavior. `npx vitest run src/calls.test.ts`
  failed all three cases at their behavioral assertions: both deletion paths
  left `#a` selected, and the overlapping mark sequence sent A:10 twice.
  Removed the detached worktree afterwards.
- `cd cmd/ox/web && npm run lint` — passed Biome and TypeScript.
- `cd cmd/ox/web && npx vitest run` — 75 passed.
- `cd cmd/ox/web && npx playwright test` — 74 passed, 10 existing skips. Both
  projects passed the reconnect, streaming, reasoning, navigation, dialog, and
  notification interactions, including the previously flaky approval case
  after the approved closed-stream fix. Full log:
  `/tmp/ox-017-review-playwright.log`. The original failing trace remains at
  the path recorded in the work log; no additional rerun was needed.
- Inspected the four streaming and refreshed screenshots in
  `/tmp/ox-017-evidence/`. On both desktop and phone the expanded reasoning
  survives content updates and replacement history. The work log records the
  render probe showing only the transcript re-rendered on twelve tail-only
  batches in each browser.

## Verdict

The staged change meets the six planned items and the approved fixture fix.
The regression tests distinguish the old behavior from the new, and all
applicable web-client checks pass. No review fixes or product decisions are
needed.
