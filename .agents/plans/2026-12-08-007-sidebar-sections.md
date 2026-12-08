# The sidebar's sections, ordering, workspace groups, and rows

## Goal

Deliver task 1 of 8 of
[milestone 2](../../docs/dev/web-ui/milestones/2-sidebar.md): how the sidebar
holds and renders its state, recorded in `docs/dev/architecture.md`, and the
rules built on it. The segmented control chooses Active, Workspaces (the
default), and Archived. Workspace groups sort by name, Finder-style, with ties
broken by path. Within a workspace, pinned top-level sessions come first,
newest first, then the other top-level sessions, newest first. Active keeps a
top-level session that is pinned or where it or any descendant is neither
parked nor archived, drops a workspace with nothing listed, and reads "No Active
Sessions" when nothing is left. Archived lists archived top-level sessions
grouped by workspace. An empty Workspaces section reads "No Workspaces", and an
empty Archived section "No Archived Sessions", as the milestone's decisions
record. A workspace heading collapses its group from anywhere on
the heading and has no chevron when the group lists nothing; Workspaces and
Active share collapse state, and Archived keeps its own. The shared row has a
one-line title and selects its session on click. The store applies the session
notifications these rules read, so the sidebar stays current.

Later tasks build children and family chevrons (task 2), the title's fade,
weight, shimmer, and trailing marks (task 3), menus and dialogs (tasks 4–6), and
unread and notifications (task 7).

Scenes: `iphone-sidebar`, `parity-sidebar-active-empty`,
`parity-sidebar-archived`, `parity-sidebar-collapsed`, `parity-archived`.

## Related code

- `cmd/ox/web/src/store.ts`: `State`, `createStore`, `reduce`, `useOx`. The
  reducer handles only `workspace/created` and `workspace/removed`; every other
  notification keeps the state. `sessionLabel` scans the listing for the detail's
  title.
- `cmd/ox/web/src/protocol.ts`: `ListedSession`, `Workspace`, `Notifications`.
  `workspace/list` gives each workspace's sessions oldest first, and
  `session/created` comes after the listing for a newer session
  (`docs/dev/protocol.md`, "`workspace/list`" and "Workspace and session
  events").
- `cmd/ox/web/src/App.tsx`: the one component that reads the store, the route,
  and the layout; it renders a layout.
- `cmd/ox/web/src/DesktopLayout.tsx`, `PhoneLayout.tsx`: each renders an empty
  `<nav aria-label="Sessions" aria-busy>`. The desktop sidebar header holds only
  Hide Sidebar, pushed to the end; the phone's sidebar header is empty.
- `cmd/ox/web/src/navigation.ts`: `open` and `back`. "Selecting a session
  replaces the entry" is a documented rule with no caller yet.
- `cmd/ox/web/src/Button.tsx`: the shared `Button` and `IconButton` the new
  components sit beside.
- `cmd/ox/web/src/tokens.css`: the scales; `:root[data-layout="phone"]`
  overrides the tokens whose phone value differs.
- `git show web-modules:cmd/ox/web/src/sidebarModel.ts` and
  `web-modules:cmd/ox/web/sidebarModel.test.mjs`: the earlier model. Its Finder
  collator, `directoryName`, `isActive`, and "newest first is the reverse of
  oxd's order" carry over; its drafts, rows keyed by group, neighbors, and marks
  do not.
- `scripts/screenshots.py`: the stand-in `oxd` lists a scene's sessions sorted
  by `created_at` (from `ago`), takes `pinned`, `archived`, and nested
  `children`, and pushes no notifications, so live updates are tested in the
  store's unit tests.
- Scenes' actions name the segments `radio` "Active" and "Archived", rows
  `button` by title, and click the heading text "basalt".

## Decisions

**Measurements.** Measured in Chromium and WebKit headless on this Mac, with a
throwaway React page of 20 workspaces and 1,000 or 3,000 sessions, rows holding
a title, an icon, and an age:

| Work, 1,000 sessions                       | Chromium | Chromium at ¼ CPU | WebKit |
| ------------------------------------------ | -------- | ----------------- | ------ |
| Derive the groups                          | 0.1 ms   | under 1 ms        | ≤ 1 ms |
| One session's update, memoized rows        | 0.1 ms   | 0.6 ms            | ≤ 1 ms |
| One session's update, rows not memoized    | 0.5 ms   | 3.2 ms            | ≤ 1 ms |
| Minute tick, `now` passed to every row     | 0.5 ms   | 2.8 ms            | ≤ 1 ms |
| Minute tick, only the ages read a clock    | 0.5 ms   | 1.6 ms            | ≤ 1 ms |
| Mount and two frames                       | 27 ms    | 50 ms             | 30 ms  |

At 3,000 sessions an update costs 1.2 ms at ¼ CPU, and mounting takes 61–78 ms.
CSS animations whose `startTime` is set to 0 share the document timeline's phase
in both engines.

**How the listing becomes rows.** The store keeps `listing` in the protocol's
shape. `Sidebar` derives its groups with `useMemo(() => sidebarGroups(listing,
section, collapsed), …)`, recomputed whenever the listing changes; at 0.1 ms
for 1,000 sessions no incremental index pays for itself. Newest first is the
reverse of oxd's order, since the listing is oldest first and `session/created`
appends.

**How an update re-renders only its rows.** The reducer replaces only the
changed session's object, its workspace, and the listing array, keeping every
other object by reference, and keeps the state itself when nothing changes.
`SessionRow` is `memo`, takes its `ListedSession`, a `selected` boolean, and a
stable `onSelect`, so an update re-renders the list's elements and the one row
whose session changed. Memoizing costs a fifth of re-rendering every row.

**Per-row clocks.** The age mark (task 3) reads a minute clock that `App` reads
and passes down to every row, so each minute re-renders every row. Measured, that
costs 2.8 ms a minute at ¼ CPU against 1.6 ms for clocks read by the age labels
themselves, and it keeps `App` the one component that reads an outside source.
The shimmer (task 3) is a CSS animation that React never re-renders: each
shimmering title sets its animation's `startTime` to 0, so every title sweeps in
step on the document timeline.

**`src/sidebar.ts`**, a plain module, owns every rule of what the sidebar lists:

```ts
// Section is the part of the listing the sidebar shows.
export type Section = "active" | "workspaces" | "archived";

// Collapsed is the workspaces the user collapsed: Workspaces and Active share
// one set, and Archived keeps its own.
export type Collapsed = Readonly<Record<"workspaces" | "archived", ReadonlySet<string>>>;
export const noneCollapsed: Collapsed;
export function toggleCollapsed(collapsed: Collapsed, section: Section, workspaceId: string): Collapsed;

// SidebarGroup is a workspace as a section shows it: its name, the top-level
// sessions it lists, in order, and whether the user collapsed it.
export type SidebarGroup = {
  id: string;
  name: string;
  sessions: readonly ListedSession[];
  collapsed: boolean;
};
export function sidebarGroups(listing: readonly Workspace[], section: Section, collapsed: Collapsed): SidebarGroup[];

// emptyText is what section reads when it lists no group.
export function emptyText(section: Section): string;

// workspaceName is the last component of a workspace's path.
export function workspaceName(path: string): string;
```

- Groups sort by `workspaceName` with `new Intl.Collator(undefined, { numeric:
  true })`, then by path, compared by code unit.
- Each group's sessions are its top-level sessions (no `child`), newest first,
  pinned ones moved ahead in the same order. The order is the same in every
  section.
- Workspaces: every workspace, listing its sessions that are not archived. A
  workspace whose sessions are all archived, or that has none, lists nothing.
- Active: the Workspaces lists, keeping a session that is `pinned` or live,
  where live is "not archived and not `parked`, or a child is live", over the
  workspace's sessions grouped by `child.parent_id`. A group with nothing left
  drops out.
- Archived: each workspace's archived top-level sessions; a group with none
  drops out.
- `emptyText` is "No Active Sessions" for Active, "No Workspaces" for
  Workspaces, and "No Archived Sessions" for Archived.

**Store.** `State` gains `section: Section`, starting at `"workspaces"`, and
`collapsed: Collapsed`, starting at `noneCollapsed`. They live in the store,
which a reconnect and a switch between the desktop and phone layouts leave in
place; a reload resets them, as Ox.app's store did. Methods: `setSection` and
`toggleCollapsed(section, workspaceId)`, both stable references for components.

`reduce` applies, while the listing is loaded:

| Notification                             | Change                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `session/created`                        | Appends the session, its params without `workspace_id`, to that workspace. |
| `session/destroyed`                      | Removes the session.                                                    |
| `session/archived`, `session/unarchived` | Sets `archived: true`, or drops the field.                              |
| `session/pinned`, `session/unpinned`     | Sets `pinned: true`, or drops the field.                                |
| `session/labeled`                        | Sets `label`.                                                           |
| `session/update` of type `state`         | Sets `state` to its `state`.                                            |
| `session/update` of type `parked`        | Sets `state` to `"parked"`.                                             |

A helper `changeSession(state, id, change)` finds the session, applies `change`,
and returns `state` unchanged when the session is missing or `change` returns
the same object, so a repeated `state` update notifies no one. Every other
`session/update` type returns before searching, since text deltas are the
stream's bulk. `unread` stays as listed until tasks 3 and 7 add its readers.
`protocol.ts`'s `Notifications` gains each method's params.

**Navigation.** `navigation.ts` gains `select(id)`: when the route names another
session, it replaces the entry with `sessionRoute(id)` and notifies listeners, so
a row click shows the session's detail, on the phone at the session level.
Clicking the selected session's row changes nothing.

**Components.**

- `Row.tsx`, the shared row: a `<button>` filling its row, its title on one line
  (`white-space: nowrap`, overflow hidden; task 3 adds the fade),
  `aria-current="page"` while `selected`, `--color-fill` behind a selected row
  and `--color-fill-subtle` on hover, and the button's focus ring. Props:
  `title`, `selected`, `onClick`.
- `SegmentedControl.tsx`: `<div role="radiogroup" aria-label>` of native radio
  inputs, visually hidden but focusable, each in a `<label>` with `title` and
  its Lucide icon, the input named by `aria-label`. Props: `label`, `options:
  { value, label, icon }[]`, `value`, `onChange`. The checked segment has a
  `--color-fill` pill inside a `--radius-full` track. Each segment is
  `--icon-button-size` with an `--icon-size` icon, so the phone's are larger.
- `Sidebar.tsx`:
  - `SectionControl({ section, onChange })`: `SegmentedControl` "Sections" with
    Active (`Zap`), Workspaces (`Folder`), and Archived (`Archive`).
  - `Sidebar({ listing, section, collapsed, selected, onToggle, onSelect })`:
    each group is a `<section aria-label={name}>` whose `<h2>` holds, when the
    group lists sessions, a `<button aria-expanded>` filling the heading with
    the name and a `ChevronDown` or `ChevronRight`, and otherwise the name
    alone. An open group lists its sessions as `<ul>` of `<li>` `SessionRow`s.
    With no groups it shows `emptyText(section)` centered, secondary, at body
    size.
  - `SessionRow`, `memo`: `Row` titled `session.label`, `onClick` calling
    `onSelect(session.session_id)`.
- `DesktopLayout` and `PhoneLayout` take `sections` (the control, at the start
  of the sidebar's header, Hide Sidebar staying at its end) and `sessions` (the
  nav's content). The phone's sidebar header lays out like the pushed headers.
- `App` reads `listing`, `section`, and `collapsed`, and passes
  `<SectionControl section onChange={store.setSection} />` and, once the
  listing loads, `<Sidebar … selected={id} onToggle={store.toggleCollapsed}
  onSelect={select} />`.

**Styling.** The heading is `--weight-semibold` in `--color-label-secondary`,
its chevron after the name with `--space-3` between. New tokens, each with a
phone override: `--row-height` under Controls (44px on the phone) and
`--text-subheading` under Type (`var(--text-sm)`, and a larger step on the
phone). Every other value takes the nearest step of an existing scale.

## Check your assumptions

None.

## Test plan

- `src/sidebar.test.ts` (new, Vitest). It guards the listing rules, which no
  existing test reaches.
  - Workspaces sort Finder-style (`a9`, `a10`, `alpha`, `Beta`, `w`), and a
    trailing slash leaves the name; equal names sort by path (`/a/app/` before
    `/z/app`).
  - Within a workspace: pinned sessions first, newest first, then the rest,
    newest first; children and archived sessions are not listed in Workspaces;
    a workspace with no sessions, or only archived ones, is a group with none.
    An empty listing leaves no groups, and `emptyText` reads "No Workspaces".
  - Active keeps a pinned parked session, a running, idle, background, and
    waiting one, a parked session with a running child, and one with a parked
    child whose child is running; it drops a parked session whose descendants
    are all parked or archived, and an archived one. A workspace with nothing
    kept drops out; an all-parked listing leaves no groups, and `emptyText`
    reads "No Active Sessions".
  - Archived lists archived top-level sessions, pinned first then newest first,
    leaving out their children and workspaces without one. A listing with
    nothing archived leaves no groups, and `emptyText` reads "No Archived
    Sessions".
  - `toggleCollapsed` in Workspaces reads collapsed in Active and not in
    Archived, and in Archived the reverse; toggling again opens the group.
- `src/store.test.ts`:
  - `session/created` appends the session, without `workspace_id`, to its
    workspace; ignored before the listing loads, beside the existing
    workspace case.
  - `session/destroyed` removes it; archived, unarchived, pinned, unpinned, and
    labeled set and clear their fields; `state` and `parked` updates set
    `state`.
  - A `state` update replaces that session and its workspace, keeping the other
    sessions and workspaces by reference (`toBe`).
  - The existing "keeps the same state" batch gains a `state` update repeating
    the session's state.
  - `setSection` and `toggleCollapsed` change `section` and `collapsed`, which
    `setListing` keeps.
- `tests/sidebar.spec.ts` (new, Playwright, both projects). It guards what the
  user sees and does in the sidebar, which no existing spec seeds. Scene, oldest
  first: `zinc` with `Zz1Old00aaa` "Old idle" (parked), `Zz2Pin00aaa` "Pinned
  parked" (parked, pinned), `Zz3Run00aaa` "Running", `Zz4Arc00aaa` "Archived
  one" (parked, archived), and `Zz5Par00aaa` "Parked parent" (parked) with child
  `Zz6Kid00aaa` "Busy child" (running); `amber` with `Am1Nap00aaa` "Napping"
  (parked); and `empty` with none. Groups are found as regions by name, rows as
  list items.
  - Radio "Workspaces" is checked at load. Headings read `amber`, `empty`,
    `zinc` in order; `zinc` lists "Pinned parked", "Parked parent", "Running",
    "Old idle".
  - Radio "Active": only `zinc`, listing "Pinned parked", "Parked parent",
    "Running".
  - Radio "Archived": only `zinc`, listing "Archived one".
  - Clicking the heading `zinc` (its center, past the name) collapses it: its
    button reads `aria-expanded="false"` and it lists nothing. Active shows it
    collapsed; opening it there opens it in Workspaces. Archived shows `zinc`
    open; collapsing it there leaves Workspaces' open, and returning to
    Archived finds it collapsed.
  - The heading `empty` shows with no button named `empty`.
  - Clicking the row "Running" sets the URL to `#Zz3Run00aaa` and shows heading
    "Running"; on the desktop the row reads `aria-current="page"`, and on the
    phone the session level shows with "Back".
  - A second describe with a parked session and an archived one: radio
    "Active" shows "No Active Sessions" and no heading.
  - A third describe with `workspaces: []`: Workspaces shows "No Workspaces"
    and no heading, and radio "Archived" shows "No Archived Sessions".
- `tests/connection.spec.ts`, the dropped-stream test, desktop branch: before
  the drop, choose "Active" and collapse `atlas`; after reconnecting, "Active"
  is checked and `atlas` reads `aria-expanded="false"`.

## Implementation plan

1. `src/protocol.ts`: the session notifications' params.
2. `src/sidebar.ts` and `src/sidebar.test.ts`.
3. `src/store.ts`: `section`, `collapsed`, `setSection`, `toggleCollapsed`,
   `changeSession`, and the reducer cases; `src/store.test.ts`.
4. `src/navigation.ts`: `select`.
5. `src/tokens.css`: `--row-height` and `--text-subheading` with phone
   overrides.
6. `src/Row.tsx`, `src/SegmentedControl.tsx`, and `src/Sidebar.tsx`, each with
   its CSS module.
7. `src/DesktopLayout.tsx`, `src/PhoneLayout.tsx`, and their CSS modules:
   `sections` and `sessions`.
8. `src/App.tsx`: read `listing`, `section`, and `collapsed`; pass the control
   and the list.
9. `tests/sidebar.spec.ts` and the reconnect assertions in
   `tests/connection.spec.ts`.
10. `make test-web`, then `make compare ONLY="iphone-sidebar
    parity-sidebar-active-empty parity-sidebar-archived parity-sidebar-collapsed
    parity-archived"`, reading every side-by-side for the segmented control, the
    workspace headings and their chevrons, the top-level rows' titles and
    selection, and "No Active Sessions". Children, marks, bold titles, fades,
    and the footer's and header's other buttons are later work. Check the phone
    layout in Safari in the iOS Simulator.
11. `docs/dev/architecture.md`, then `make format-docs`.

## Documentation updates

- `docs/dev/architecture.md`, "Web client":
  - Module table: `sidebar.ts` (what the sidebar lists in each section, in what
    order, and which groups are collapsed); `Sidebar.tsx` (the section control
    and the session list); `Row.tsx` and `SegmentedControl.tsx` join the shared
    components' row; `navigation.ts`'s entry names `select`.
  - Owner table: the store also owns the sidebar's section and collapse state.
  - "State": the store applies the session notifications the sidebar reads,
    replacing only the changed session, its workspace, and the listing, and
    keeping the state when nothing changes. The section and collapse state live
    in the store, so a reconnect and a switch of layout keep them.
  - A "Sidebar" subsection before "Long lists": the groups derived from the
    listing in render, memoized on the listing, section, and collapse state, at
    0.1 ms for 1,000 sessions; memoized rows taking their session's object, so
    an update re-renders the list's elements and one row, 0.6 ms at ¼ CPU for
    1,000 sessions; the age's minute clock read by `App` and passed to every
    row, 2.8 ms a minute at ¼ CPU for 1,000 rows; and the shimmer as a CSS
    animation started at the document timeline's origin, so titles sweep in
    step and nothing re-renders.
  - "Long lists": the sidebar and the file tree render every row, since 1,000
    memoized rows mount and paint within two frames.
