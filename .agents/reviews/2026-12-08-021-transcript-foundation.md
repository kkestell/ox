# Review: Transcript foundation

## Scope and coverage

Reviewed the staged change against
`.agents/plans/2026-12-08-014-transcript-foundation.md` and the text portion of
`docs/dev/web-ui/milestones/3-transcript.md`. Traced the daemon's recorded and
live updates into the selected load, connection batch boundaries, transcript
projection, Markdown preview and finished rendering, component lifetime, and
browser tests. There is no separate brief.

Gaps:

- The work log records desktop, phone, and native Simulator Safari selection
  checks. The review repeated the automated browser interaction but not the
  manual Simulator or performance measurements. Windowing, highlighting,
  following, and non-text rows are outside this change.

## Summary

| ID | Severity | Category    | Fix   | Title                                         |
| -- | -------- | ----------- | ----- | --------------------------------------------- |
| F1 | Medium   | Correctness | Fixed | A provisional table freezes the previous block |
| F2 | Low      | Testing     | Fixed | Scheduler test passes before the change        |

## F1. A provisional table freezes the previous block

Medium · Correctness · Fixed · `cmd/ox/web/src/markdown.ts:44`

A Markdown table's existence depends on its second line, the delimiter row.
While that line is still arriving, the preview can recognize a table after an
unbroken paragraph and freeze the previous paragraph, even though another
fragment can invalidate the table. The preview then renders two paragraphs
where the document has one. It stays wrong until the reply finishes or the
snapshot reloads.

### Evidence

The Markdown parser reads `paragraph\ncolumn A | column B\n---|---` as a
paragraph and table. Appending `x` makes it one paragraph instead. The
project's new preview test failed before the fix because the prior paragraph
had already been frozen with the delimiter incomplete.

### Fix

Wait for the delimiter line to finish before freezing blocks preceding a
new table. The test checks both an invalidating fragment and a line ending
that confirms the table.

## F2. Scheduler test passes before the change

Low · Testing · Fixed · `cmd/ox/web/src/scheduler.test.ts`

The replacement scheduler case tests the existing `schedule()` function's
frame behavior, not the connection's changed choice to schedule rather than
use `soon()`. The new connection test already exercises scheduling work from
inside a running frame and asserts the observable delivery order.

### Evidence

The replacement scheduler case passed on the detached base revision. The
connection test failed there because the second notification was delivered
in a task before the next frame.

### Fix

Remove the redundant replacement case and retain the connection regression
and existing scheduler timing cases. The obsolete `soon()` test remains
removed.

## Checks run

- Created a detached worktree at `46d01b39`, installed its dependencies with
  `npm ci`, and ran the changed connection and scheduler regressions. The
  connection test failed as expected; the scheduler case passed (F2).
- Ran the transcript interaction and the extended navigation and reconnect
  cases in both Playwright projects on the base. All six failed on the
  missing transcript content. The new Markdown and projection unit cases and
  the extended selected-load cases require interfaces added by the change.
  Removed the detached worktree after the checks.
- Ran the table-boundary regression before the fix; it failed as expected.
- `make lint-web`, `npx vitest run`, and `npx playwright test --workers=4`
  (the latter two in `cmd/ox/web`) after the fixes: lint and type checks
  passed, 55 unit tests passed, and 72 browser tests passed with 10
  layout-specific skips.

## Verdict

F1 and F2 are fixed. The transcript foundation satisfies the reviewed text
projection and rendering requirements. No product decision is needed.
