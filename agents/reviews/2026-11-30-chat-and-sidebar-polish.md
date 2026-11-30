# Activity bar for the left panel

## Scope and coverage

Uncommitted changes on `chat-and-sidebar-polish` at base `3f24bcf`, against
`agents/plans/2026-11-30-chat-and-sidebar-polish.md`. Out of scope, as the
requester stated: commit `3f24bcf`; the edit to the "a wide table scrolls inside
its reply" spec; the `PanelToggle` file/X icons; the shared `h2` rule for the
two panel titles. The last two were checked only for breakage of what the plan
touches (the dimming rule, the Files header button rule): none.

The requirements diff matches the plan's Requirement changes word for word:
Pull request list, Pull request updates, GitHub sign-in, Panel toggles, Layout
through navigation, Narrow screens. `docs/architecture.md` changes the
`createPanels` ownership sentence; the rest of its diff is table realignment.

Intent holds: one source for the left panel's state (`left` / `drawer` as
`View`), `view()` derived from it, one `selectView` rule for both layouts, no
remembered view. No stale references to `SessionsToggle`, `Toggle sessions`,
`sidebar-tabs`, `moveTab`, `leftmostTop` remain.

Gaps:

- No `/ox-work` final response came with the request; the checks below are the
  ones this review ran.
- The look was not judged; the user does that.

## Summary

| ID | Severity | Category | Action   | Status | Title                                                  |
| -- | -------- | -------- | -------- | ------ | ------------------------------------------------------ |
| F1 | Low      | Testing  | Fix      | Open   | No spec taps the other icon to switch views on a phone |
| F2 | Low      | Simplicity | Rejected | —    | `Sash` falls back to the wrapper's next sibling        |
| F3 | Low      | Construction | Rejected | —  | `display: contents` wrapper on the wide layout         |

## F1. No spec taps the other icon to switch views on a phone

Low · Testing · Fix · `cmd/ox/web/e2e/workspace.spec.ts:1558`

The Narrow screens requirement says the strip's icon for the view showing closes
the left panel and the other icon switches its view. The phone spec covers
closing by the showing icon, by the scrim, and by picking a session, but never
taps the other icon. The wide path is covered in `pullRequests.spec.ts`, but the
narrow `selectView` branch (`drawer` as a `View`, and from `"right"`) has no
spec.

### Evidence

`grep viewIcon` shows `Pull requests` used only in `pullRequests.spec.ts`
(wide). In the phone block, only `viewIcon(page, "Sessions")` is tapped.

### Action

In "the session list closes on picking a session, tapping outside it, or the
showing view's icon", after opening the drawer tap `Pull requests`, expect its
`aria-pressed` true and the Sessions icon false, then tap Sessions to return.
Layer: e2e, in that existing spec.

## F2. `Sash` falls back to the wrapper's next sibling

Low · Simplicity · Rejected · `cmd/ox/web/src/Panels.tsx:154`

The shared `Sash` now reads `sash.parentElement?.nextElementSibling` when it has
no next sibling, a rule only the left panel's wrapper needs. Reached only when
`nextElementSibling` is null, which no other caller produces (every other sash
sits between two cells). With the wrapper laid out by `display: contents`, the
sash must sit inside it so its previous sibling is `nav`; the following element
is then `.center`, which the fallback finds. Rejected: it is the plan's
structure, one line with a comment, and the "Resize sessions" drag specs pass.
The alternative, an explicit target passed by the caller, costs more than it
saves.

## F3. `display: contents` wrapper on the wide layout

Low · Construction · Rejected · `cmd/ox/web/src/style.css:318`

The wrapper exists so the narrow drawer slides strip and panel as one piece.
Wide, `display: contents` makes the strip, `nav`, and sash flex items of the
layout row, so layout, `.center` sizing, and the sash's previous sibling behave
as before. Rejected: confirmed by the full e2e run (resizing, panel hidden and
shown, breakpoint crossing), and the plan chose it over a second element kept in
step.

## Checks run

- `npm --prefix cmd/ox/web run lint`: exit 0 (25 existing warnings, no errors).
- `node --test cmd/ox/web/tabs.test.mjs cmd/ox/web/style.test.mjs`: 25 passed.
- `make e2e`, once, against the final tree including the out-of-scope edits:
  307 passed, 4 skipped, 0 failed.
- The reworded "wide table scrolls inside its reply" spec: the first column
  still holds the full path, so the table stays wider than its 390px box, the
  last cell starts out of view, scrolls into view, and the transcript does not
  scroll sideways. Its intent holds and it passed.
- Not run: `make test` Go suites and `make live`; neither observes a web-client
  layout change.

## Verification 1

Revision checked: the uncommitted working tree on base `3f24bcf`, with the new
spec in `workspace.spec.ts`.

| ID | Status   | Evidence                                                                                                                                                                              |
| -- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | "the other icon switches the session list drawer's view" (`workspace.spec.ts:1575`) taps Pull requests then Sessions on a phone, checks `aria-pressed` on both icons and the shown region. |
| F2 | —        | Rejected.                                                                                                                                                                             |
| F3 | —        | Rejected.                                                                                                                                                                             |

No new findings. Checks run: `npx playwright test e2e/workspace.spec.ts -g "on a
phone"`: 14 passed, including the new spec; `npm run lint`: exit 0.
