# Review: Sidebar visual closing adjustments

## Scope and coverage

Reviewed the staged changes to `Menu.module.css`, `PhoneLayout.module.css`,
`Row.module.css`, `SegmentedControl.module.css`, `Sidebar.module.css`, and
`tokens.css` against the approved visual findings for
`docs/dev/web-ui/milestones/2-sidebar.md`, the token rules in `AGENTS.md`, and
the styling section of `docs/dev/architecture.md`. No separate brief exists.

Traced all consumers of the changed shared tokens. The phone secondary-label
change also affects the connection notice, empty states, sidebar headings, row
ages and shimmer, and background and running marks; these are secondary
labels or marks. The disabled menu label retains its former light and dark
colors independently. The sidebar surface token is read by the desktop layout
and the waiting icon; the phone override matches the phone level's background.
Menu height and width affect all sidebar menus and their positioning, which is
calculated from measured menu dimensions. Row selection and focus rules remain
unchanged; removing hover also prevents hover from overriding selection. The
new component values and header border width are centralized in the tokens file.

Gaps:

- This code review does not repeat the closing visual comparisons or iOS
  Simulator check. The browser tests check behavior, not pixels. The supplied
  desktop waiting-mark references show unselected rows.

## Summary

| ID | Severity | Category | Fix   | Title                                |
| -- | -------- | -------- | ----- | ------------------------------------ |
| F1 | Low      | Comments | Fixed | Waiting mark comment implies a hole  |
| F2 | Low      | Comments | Fixed | Hairline comment implies fixed pixels |

## F1. Waiting mark comment implies a hole

Low · Comments · Fixed · `cmd/ox/web/src/Sidebar.module.css:58`

The exclamation is painted in the sidebar color, not cut out of the icon.
When a waiting session is selected, its exclamation retains that color rather
than the selected fill. The new comment implies transparency, hiding this
limitation from future readers. The selected mark remains recognizable; the
approved solid-color approach is proportionate to the visual references, and
a more elaborate rendering mechanism is not warranted.

### Evidence

`Row.module.css` applies `--color-fill` to selected rows, while the exclamation
stroke in `Sidebar.module.css` always reads `--color-sidebar`. `SessionRow`
can be selected while its session is waiting.

### Fix

Describe the sidebar-colored exclamation as an approximation of a knockout.
The rendering itself is unchanged.

## F2. Hairline comment implies fixed pixels

Low · Comments · Fixed · `cmd/ox/web/src/tokens.css:74`

A CSS length of 0.5px does not guarantee a single device pixel at every device
pixel ratio. The comment next to the new token suggests otherwise.

### Fix

Keep the rule that a 1px border is written in place, and remove the misleading
device-pixel claim. The approved header border width is unchanged.

## Checks run

- Traced the changed tokens and the row, menu, segmented control, desktop and
  phone layout styles and components; inspected the sidebar mark references.
- `make lint-web`: Biome and TypeScript passed.
- `npm --prefix cmd/ox/web test`: 50 Vitest tests passed; 70 Playwright tests
  passed with 10 layout-specific skips. No tests were added by the change.

## Verdict

F1 and F2 are fixed. The staged adjustments meet the approved design and the
token rules. The waiting mark's selected-state color approximation is a
reasonable limitation; no product decision or additional code is warranted.
