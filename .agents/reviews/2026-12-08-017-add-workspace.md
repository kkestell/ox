# Review: Add Workspace footer icon

## Scope and coverage

Reviewed the follow-up changes in `cmd/ox/web/src/App.tsx` and
`cmd/ox/web/src/DesktopLayout.module.css` against
`.agents/plans/2026-12-08-012-add-workspace.md`, the requested layout-specific
icons (superseding the plan's single-icon decision), and the sidebar
references. The earlier review, `2026-12-08-016-add-workspace.md`, covers the
rest of the task. There is no separate brief.

Gaps:

- The review does not repeat the previous iOS Simulator check because the
  phone's icon and styling are unchanged. It checks the phone in WebKit.
- Settings and the other controls outside this task are out of scope.

## Summary

No findings.

## Checks run

- Traced the layout choice, common `IconButton`, footer flex row, and token
  color. The accessible name, click handler, and hit area are unchanged.
- `make compare ONLY='parity-sidebar-marks parity-sidebar-active-empty iphone-sidebar'`:
  captured both themes at desktop and phone widths. Inspected the bottom-left
  detail for the populated desktop in light mode, empty desktop in dark mode,
  and phone in light mode. The desktop plus has the requested secondary color
  and corner placement, and the phone uses the existing folder-plus icon.
  The plus uses the shared icon size rather than an exact pixel match to the
  reference glyph.
- `make test-web`: lint and TypeScript passed, 44 unit tests passed, and 62
  Playwright tests passed with 10 platform-specific skips and no retries.
  This follow-up adds no tests; the previous review verified the task's new
  test against the base revision.
- `git diff --cached --check`: passed.

## Verdict

The follow-up matches the requested desktop and phone icon treatments, with
no change to the Add Workspace interaction. No fixes or decisions are needed.
