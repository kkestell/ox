# Sidebar titles and trailing marks review

## Scope and coverage

Reviewed the staged implementation of task 3 of milestone 2 against its plan
(`.agents/plans/2026-12-08-009-sidebar-titles-and-marks.md`) and the milestone's
row requirements. Traced mark priority, title emphasis, age calculation,
unread notifications through the listing store, minute clock lifetime, and
row rendering and interaction. Checked the daemon's unread event payloads and
listing field against the client protocol.

Gaps:

- Did not repeat the worker's visual comparison, animation phase checks, or
  iOS Simulator check. The fix changes pointer hit-testing, not appearance.

## Summary

| ID | Severity | Category    | Fix   | Title                              |
| -- | -------- | ----------- | ----- | ---------------------------------- |
| F1 | Medium   | Correctness | Fixed | Running spinner intercepts clicks  |

## F1. Running spinner intercepts clicks

Medium · Correctness · Fixed · `cmd/ox/web/src/Row.module.css:123`

The row's select button extends its click target over the whole row with an
absolutely positioned pseudo-element. The spinner's rotation creates a
stacking context painted above that target, so clicking the mark on a running
session does not select the row. Other marks do not need their own click
handlers either.

### Evidence

In the running client serving `parity-sidebar-priority`, Chromium at desktop
width and WebKit at phone width both reported the spinner SVG as the element
under the pointer at the center of the Running mark. Clicking that point left
the URL unchanged instead of opening the session.

### Fix

Make the shared row's trailing mark pointer-transparent. Its accessible
description is unchanged. Extend the existing marks Playwright case to click
the Running icon and verify the URL names the running session in both layouts.

## Checks run

- In a detached worktree of `8f8f0e6`, installed dependencies with `npm ci`,
  copied the added browser cases, and ran
  `npx playwright test tests/sidebar.spec.ts --grep 'marks (shows|updates)'`.
  All four failed on the base revision because the buttons lack mark and age
  descriptions. Removed the worktree afterwards. The three new unit cases
  import interfaces added by this change and cannot build against the base.
- Reproduced F1 in both browser engines before fixing it.
- `make test-web` after the fix: lint and type checking passed; 41 unit tests
  and 46 Playwright tests passed (10 layout-specific skips).

## Verdict

Ready. F1 restores selection across the whole row. The remaining behavior
matches the plan, and no product decisions remain.
