# Activity bar for the left panel

## Goal

The left panel has a show/hide toggle (`SessionsToggle`) that moves between the panel's header and the tab strips, plus Sessions / Pull requests tabs inside the panel. Replace both with a thin vertical strip of two icons, Sessions and Pull requests, at the far left of the page, as in VS Code's activity bar. Clicking an icon opens the panel on that view; clicking the icon of the view showing closes the panel; clicking the other icon switches the view. Web client only; the right panel and its toggle do not change.

On a narrow screen the header keeps a button that opens the drawer. The strip sits at the drawer's left edge, so the page keeps its full width.

## Related code

- `cmd/ox/web/src/Panels.tsx` — `createPanels` owns whether each panel shows (`left`, `right`, narrow `drawer`); `SessionsToggle` is removed; `PanelToggle` stays.
- `cmd/ox/web/src/Sidebar.tsx` — owns the selected tab (`tab` signal), the tablist with arrow-key handling, and the tabpanels. `hidden` gates the Pull requests poll.
- `cmd/ox/web/src/App.tsx` — renders `Sidebar`, the scrim, and the sash; `BareStrip` and the `Show` at `panels.sessions()` read the panel state.
- `cmd/ox/web/src/TabArea.tsx` — renders `SessionsToggle` in the leftmost top strip (wide, lines ~376) and in the narrow strip (~466).
- `cmd/ox/web/src/style.css` — `nav`, `.sidebar-tabs`, the narrow drawer rules, the touch block, the panel-toggle dimming rule.
- `cmd/ox/web/src/PullRequests.tsx` — mounted only while its view shows, so its poll asks `oxd` only then.
- `cmd/ox/web/e2e/{pullRequests,workspace,layout,session}.spec.ts`, `ui.ts` — specs that use the tabs and `Toggle sessions`.

## Decisions

- **Requirements:** see Requirement changes. Every behavior stays client-local; nothing crosses the relay, so request lifecycle concerns (in flight, lost reply, reconnect) do not apply. Through a reconnect or session switch the panel state is unchanged, as today.
- **Construction / Ownership:** one source for the left panel's state, in `createPanels`, replacing the open flag in `Panels` plus the `tab` signal in `Sidebar` (two facts that had to agree):
  - `type View = "sessions" | "pull_requests"`.
  - Wide: `left: View | undefined`, default `"sessions"`. Narrow: the existing `drawer` becomes `View | "right" | undefined`, so at most one drawer shows and the right drawer can never coexist with a left view.
  - `view(): View | undefined` is what the left panel shows (the narrow drawer's view when it holds a `View`, else `undefined`). `sessions()` is removed.
  - `selectView(v)`: the layout's current state becomes `undefined` if it already equals `v`, else `v`. One rule for both layouts, for both icons.
  - `openSessions()`: narrow only; sets the drawer to `"sessions"`. This is the header button.
  - No remembered view while closed: reopening always names a view through an icon. Crossing the breakpoint keeps its rule: closes the drawer, leaves `left` as it was. `dismiss()` is unchanged.
  - No new timers, retries, locks or stored fields. Reload resets to Sessions open, as today.
- **Structure:** a new `ActivityBar` component (in `Panels.tsx`) renders the two icon buttons. `App.tsx` wraps it and the `Sidebar` in one `div.left` element: wide, a flex row (strip always shown, `nav` shown while `view()` is set); narrow, the whole wrapper is the drawer and slides as one piece, so the strip moves with it and never needs a second element kept in step. The wrapper takes the narrow drawer rules now on `nav` (position, width, shadow, safe-area padding, hidden translation). The `Sash` moves inside the wrapper after `nav` so it still resizes `nav` alone; the implementer confirms the existing "Resize sessions" drag spec passes. `Sidebar` receives `view: View | undefined` and no longer takes `toggle`/`hidden`.
- **Strip markup:** a `role="group"` named "Views" of two `<button class="icon …" aria-pressed>` named "Sessions" and "Pull requests" (existing icon classes `messages-square`, `git-pull-request`), `aria-pressed` true for the view showing. Toggle-button semantics fit the open/close behavior; no arrow-key handler is needed, so `moveTab` and the roving `tabindex` go.
- **Panel header:** the `nav`'s `.bar` becomes a title (`<h2>` "Sessions" or "Pull requests", as the Files panel has "Files") with "Add workspace" on the Sessions view only, as now. The two views become `role="region"` with `aria-label` of their names (replacing tabpanels), shown by `view()`; the Pull requests content mounts only while `view() === "pull_requests"`, replacing the `!props.hidden` guard.
- **Narrow:** the header's button becomes "Open sessions" (action, no `aria-pressed`), always rendered in the narrow strip and in `BareStrip` (which renders it only when narrow). The drawer closes by: tapping the scrim, picking a session or draft, or clicking the showing view's strip icon (the rule above). The wide tab-strip toggle is deleted, so `TabArea` loses `SessionsToggle` at its wide site and `BareStrip` shows nothing wide.
- **Styles:** add `--activity-width` (and its touch value reuses `--touch-control-width`) to `:root`; strip rules in a new `ActivityBar` section; selected icon marked by an inset left bar in `--foreground`, as the old tab underline was; replace the `.sidebar-tabs` rules; the dimming rule keeps only `.panel-right` and `.panel-left` (the open button), now without `aria-pressed`. `style.test.mjs` tokens rule applies.
- **Trust boundaries, Settings, Claude Code, Settling, Process I/O:** not touched.

## Check your assumptions

1. **The narrow header button always opens Sessions.**
   - **Plan:** On a phone, the header button opens the drawer on Sessions; Pull requests is one tap away on the strip in the drawer. Nothing remembers the last view.
   - **Alternative:** The button reopens whichever view was last open. Costs a remembered value that outlives the drawer.
2. **The blank page and a session with no panel show the strip too.**
   - **Plan:** On a wide screen the strip is always at the left edge, even with no session selected, since it is the only way to open the list. This replaces the old rule that the sessions button sat in the first tab strip.
   - **Alternative:** Hide the strip with no panel open on the blank page. Costs the user their only way to reopen the list there.

## Test plan

- `pullRequests.spec.ts` (e2e): replace "each tab shows its own panel" with icons switching views and "clicking the showing view's icon closes the panel, and the other icon reopens on its view"; delete "Left and Right move between the tabs"; "Add workspace shows only on the Sessions view"; the `tab()` and `panel()` helpers become `getByRole("button", { name })` in the strip and the region; the poll-silence clocked test uses the closed panel (the Sessions view showing and the panel closed both ask nothing).
- `workspace.spec.ts` (e2e): delete the two wide toggle-placement tests ("sessions toggle sits in…", "each panel toggle stays in place" for the sessions half); add one: from a wide screen, the strip stays on screen with the panel closed and reopens it. Narrow tests that tap `Toggle sessions` use `Open sessions`; "the session list closes…" adds closing by the showing view's icon; the breakpoint tests check `aria-pressed` on the strip instead of the toggle.
- `layout.spec.ts`, `session.spec.ts` (e2e): `toggle(…, "sessions")` and `Toggle sessions` become the strip's Sessions icon (wide) or `Open sessions` (narrow); `shownOrHidden` for sessions clicks the icon, and `narrowControlsReachable` checks the drawer's strip icons are reachable.
- Existing "Resize sessions" drag specs carry the sash move.
- Check in headless Chrome through `make dev` (`make e2e` observes layout only by role; the user judges the look). `make e2e` runs once, in this worktree.

## Implementation plan

1. `Panels.tsx`: `View`, `left`/`drawer` types, `view`, `selectView`, `openSessions`; drop `sessions()`/`toggleSessions`/`SessionsToggle`; add `ActivityBar`; add `SessionsOpener` for the narrow button.
2. `Sidebar.tsx`: drop the tablist, `tab`, `moveTab`, `toggle`/`hidden` props; take `view`; header title; regions; poll guard on `view`.
3. `App.tsx`: `div.left` wrapper with `ActivityBar`, `Sidebar`, `Sash`; scrim and `BareStrip` on `view()`/narrow; `TabArea.tsx`: remove the wide toggle, swap the narrow one for the opener.
4. `style.css`: tokens, wrapper/strip rules, narrow drawer rules on the wrapper, touch block, remove `.sidebar-tabs`.
5. Specs per the test plan; requirements text; `make test` and `make e2e`.

## Requirement changes

- **Changed: Pull request list.** Old: "A Pull requests tab beside Sessions at the top of the session list shows the open pull requests…". New: "The Pull requests icon in the strip at the left edge of the page opens the left panel on the open pull requests of every account signed in to the GitHub CLI on github.com, in three groups. …" (rest unchanged).
- **Changed: Pull request updates.** "Opening the Pull requests tab" becomes "Opening the Pull requests view"; "While the tab shows on a visible page" becomes "While the view shows on a visible page".
- **Changed: GitHub sign-in.** "the Pull requests tab says so" becomes "the Pull requests view says so".
- **Changed: Panel toggles.** Old: the session-list button and its header/tab-strip placement. New: "**Panel toggles.** A strip of two icons at the left edge of the page, Sessions and Pull requests, opens the left panel on that view, closes it when the view showing is clicked again, and switches the view when the other icon is clicked; each icon shows whether its view is showing. A button shows and hides the Files panel at the right, showing whether it is shown; it sits in the panel's header while the panel shows and at the right end of the rightmost top tab strip while it is closed. The blank page, with no session or draft, has the strip and no Files panel or its button."
- **Changed: Layout through navigation.** "which of the session list's tabs is selected" becomes "which view the left panel shows, if any"; "the Sessions tab selected" in the reload default becomes "the Sessions view showing".
- **Changed: Narrow screens.** Old: "The header holds the session list's button, … and the panel's button. The session list and the Files panel open over the page from the left and the right; either closes when the user taps outside it, picks a session or draft, or opens a file; …". New: "The header holds a button that opens the left panel, … and the Files panel's button. The left panel opens over the page from the left with the strip of icons at its edge, and the Files panel from the right; either closes when the user taps outside it, picks a session or draft (the left panel), or opens a file (the Files panel); the strip's icon for the view showing closes the left panel, and the other icon switches its view; …". The load rule is unchanged: the left panel is open on Sessions when the URL names no session.

## Documentation updates

- `docs/architecture.md`: none expected; the implementer greps it for "tab" statements about the sidebar and corrects any.
