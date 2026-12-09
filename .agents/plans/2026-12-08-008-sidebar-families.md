# Session families in the sidebar

## Goal

Deliver task 2 of 8 of
[milestone 2](../../docs/dev/web-ui/milestones/2-sidebar.md), built on task 1's
`sidebar.ts`, store, and shared `Row` (commit b54bc37). Children sit beneath
their parent, oldest first, in every section. A family is closed until opened,
and a closed family still shows each waiting descendant and the rows on the
path down to it. The family chevron is its own button that opens and closes the
family without selecting the row. Active keeps, beneath each top-level session
it lists, only the rows leading to a descendant that is neither parked nor
archived. Archived lists archived top-level families with their children.

Titles' fade, weight, shimmer, and trailing marks (task 3), menus and dialogs
(tasks 4–6), and unread and notifications (task 7) are later work.

Scenes: `parity-sidebar-families`, `parity-sidebar-open`,
`parity-sidebar-active`.

## Related code

- `cmd/ox/web/src/sidebar.ts`: `sidebarGroups` lists only top-level sessions;
  `SidebarGroup.sessions` holds them. In Active it already groups a workspace's
  sessions by `child.parent_id` and computes `live`. `toggleCollapsed` toggles
  one key in a set.
- `cmd/ox/web/src/sidebar.test.ts`: the `rows` helper maps each group to its
  session ids; the Workspaces, Active, and Archived tests each hold a child the
  current code leaves out.
- `cmd/ox/web/src/store.ts`: `State.section` and `State.collapsed`, the
  `toggleCollapsed` method, and `setListing`, which keeps both on a reconnect.
- `cmd/ox/web/src/store.test.ts`: "keeps the section and collapse state when a
  reconnect replaces the listing".
- `cmd/ox/web/src/Sidebar.tsx`: `SessionRow` (`memo`) renders `Row`; `Sidebar`
  memoizes `sidebarGroups` and renders each group's sessions as a flat
  `<ul>` of `<li>`. Its workspace-heading toggle prop is `onToggle`.
- `cmd/ox/web/src/Row.tsx`, `Row.module.css`: the shared row is one
  `<button>` filling the row, with the hover and selected backgrounds and the
  focus ring on it. `Sidebar` is its only user.
- `cmd/ox/web/src/App.tsx`: reads `section` and `collapsed` and passes
  `store.toggleCollapsed` as `onToggle`.
- `cmd/ox/web/tests/sidebar.spec.ts`: finds groups as regions by name and rows
  as list items. The "workspace groups" scene's "Parked parent" has a running
  child, which a closed family hides, so its expectations stand.
- `scripts/screenshots.py`: the stand-in `oxd` takes nested `children` with
  `archived`, and lists each workspace's sessions sorted by `created_at`.
- Scenes `parity-sidebar-open` and `parity-menu-child` click the button
  "Show Child Sessions", index 0.
- `git show 31e2775:cmd/ox/web/src/Sidebar.tsx`: the earlier client's family
  button, named "Show Child Sessions" or "Hide Child Sessions" with
  `aria-expanded`.

## Decisions

**What a section lists.** `sidebar.ts` turns each workspace's sessions into
rows, depth first:

```ts
// SidebarRow is a session's row: its depth below its top-level session, and,
// when the section lists sessions beneath it, whether its family is open.
export type SidebarRow = { session: ListedSession; depth: number; family?: "open" | "closed" };

export type SidebarGroup = { id: string; name: string; rows: readonly SidebarRow[]; collapsed: boolean };

export function sidebarGroups(
  listing: readonly Workspace[],
  section: Section,
  collapsed: Collapsed,
  openFamilies: ReadonlySet<string>,
): SidebarGroup[];

// toggleFamily opens sessionId's family when it is closed and closes it when
// it is open.
export function toggleFamily(openFamilies: ReadonlySet<string>, sessionId: string): ReadonlySet<string>;
```

- `children` is `Map.groupBy(sessions, (s) => s.child?.parent_id)` for every
  section, so each parent's children keep the listing's order, oldest first.
- A session's listed children are all its children in Workspaces and Archived,
  archived or not, and in Active only those that are `live` (the existing
  rule).
- A session is `waiting` when it is not archived and its `state` is
  `requires_action`, or a child is `waiting`. An archived session never waits,
  as task 3's marks show no state on an archived row.
- Each top-level session the section lists, in task 1's order, adds its row at
  depth 0. A row with listed children carries `family`, `"open"` when its
  session is in `openFamilies`. Then each listed child, in order, adds its own
  row at the next depth when the family is open or the child is `waiting`.
- A row without listed children has no `family`, so a pinned session whose
  children are all parked has no chevron in Active.
- `toggleFamily` and `toggleCollapsed` share a private helper that toggles a key
  in a copy of a set.

**One open state per session.** `openFamilies` holds the sessions whose
families the user opened, by session ID, in the store beside `collapsed`. A
session's row shows in Workspaces and Active, or in Archived, never both, so
one set serves every section: a family opened in Workspaces is open in Active,
as Workspaces and Active share their collapsed groups. Closing a family leaves
its descendants' families as they were, so reopening it restores them. A reload
closes every family; a reconnect keeps them, as Foundation's "keeps … opened
rows" requires. A destroyed session's ID stays in the set, harmless since IDs
are never reused.

**Active and closed families.** "A family is closed until opened" holds in
every section, so in Active a closed family shows only its waiting paths, and
opening it shows the rows leading to each live descendant.

**The row.** `Row` gains a depth and an optional disclosure:

```ts
export function Row(props: {
  title: string;
  selected: boolean;
  depth?: number;
  disclosure?: { open: boolean; label: string; onToggle: () => void };
  onClick: () => void;
}): JSX.Element;
```

It renders a `<div>` holding the select button with the title and, when
`disclosure` is set, a second `<button>` after it, so the chevron sits right
after the title as in the references. The chevron button has `aria-label` and
`title` set to `label`, `aria-expanded={open}`, and a Lucide `ChevronRight`
when closed or `ChevronDown` when open, sized `--text-subheading` like the
workspace heading's. The select button keeps `aria-current="page"` while
`selected`, and its `::after` is stretched over the whole `<div>`
(`position: absolute; inset: 0`), so a click anywhere on the row but the
chevron selects it; the chevron is `position: relative`, above the stretch. The
`<div>` takes the hover and selected backgrounds (a `selected` class) and the
row height. The select button's focus ring is drawn on its `::after`, so it
outlines the whole row. The title stays one line, clipped, and shrinks before
the chevron does. Depth indents the row: the `<div>` sets `--depth` in its
`style`, and its start padding is `calc(var(--space-4) + var(--depth) *
var(--space-6))`; the references indent 16px a level in both layouts.

**The sidebar.** `SessionRow` takes `session`, `depth`, `family`, `selected`,
`onSelect`, and `onToggleFamily`, all primitives, the session's object, or
stable callbacks, so it stays memoized: opening a family re-renders that row
and mounts the rows beneath it. It passes `disclosure` when `family` is set,
labeled "Hide Child Sessions" when open and "Show Child Sessions" when closed,
the names the scenes click. `Sidebar` takes `openFamilies` and
`onToggleFamily`, adds `openFamilies` to its memo, renders `group.rows`, and
its heading's chevron shows when `group.rows` is not empty. Its `onToggle` is
renamed `onToggleCollapsed`, since it now has two toggles, matching the store's
method names. `App` reads `openFamilies` and passes `store.toggleFamily`.

## Check your assumptions

None.

## Test plan

- `src/sidebar.test.ts`. The `rows` helper gains an `openFamilies` argument,
  empty by default, and writes each row as its ID with a leading `.` per depth
  and a trailing `+` for a closed family or `-` for an open one.
  - The Workspaces test: `old` reads `old+`.
  - New: "lists children beneath their parent, oldest first, in closed
    families". `p` with children `c1` (with child `g`), `c2`, and archived `c3`:
    closed, `p+`; `p` open, `p-`, `.c1+`, `.c2`, `.c3`; `p` and `c1` open, `p-`,
    `.c1-`, `..g`, `.c2`, `.c3`. A new test, since no existing case has more
    than one child or depth.
  - New: "a closed family shows the path to each waiting descendant". `q` with
    archived child `asks` (`requires_action`); `p` with `c`, whose children are
    `g` (`requires_action`) and `g2`, and `s`: closed, `q+`, `p+`, `.c+`,
    `..g`; `p` open, `p-`, `.c+`, `..g`, `.s`; `p` and `c` open, `p-`, `.c-`,
    `..g`, `..g2`, `.s`. A new test, since none holds a waiting child.
  - The Active test: `g` and `p` read `g+` and `p+`. With `p`, `g`, and `gc`
    open: `g-`, `.gc-`, `..ggc`, `p-`, `.c`. `pin` gains a parked child and
    reads `pin`, with no family, in Active and `pin+` in Workspaces. A running
    `top` with an idle, a parked, and an archived child, opened, reads `top-`,
    `.idle`. A parked `q` with a `requires_action` child reads `q+`, `.ask`
    while closed.
  - The Archived test: `old` reads `old+`, and opened, `old-`, `.kid`.
- `src/store.test.ts`, "keeps the section and collapse state when a reconnect
  replaces the listing": `toggleFamily("s")` before `setListing`, and
  `openFamilies` still has `s` after it; a second `toggleFamily("s")` removes
  it.
- `tests/sidebar.spec.ts`, a new describe "families", both projects. It guards
  families, which no existing scene opens. Scene, ages in minutes: `aurora`
  with "Root" (running, 120) whose children are "Port services" (parked, 110)
  with child "Bazel rules" (running, 100) and "Cache builds" (parked,
  archived, 105), and "Shelved" (parked, archived, 200) with child "Shelved
  kid" (parked, archived, 190); `basalt` with "Gateway" (idle, 300) whose
  children are "Stitching" (idle, 290), with children "Approve"
  (`requires_action`, 285) and "Resolvers" (idle, 280), and "Rate limit"
  (parked, 270), and "Solo" (idle, 60). A row's chevron is found as the button
  "Show Child Sessions" or "Hide Child Sessions" within the list item with the
  row's title.
  - "opens a family from its chevron without selecting it": `aurora` lists
    "Root" and `basalt` lists "Solo", "Gateway", "Stitching", "Approve". Root's
    "Show Child Sessions" reads `aria-expanded="false"`; clicking it lists
    "Root", "Port services", "Cache builds", the button now "Hide Child
    Sessions" with `aria-expanded="true"`, the URL has no hash, the "Root" row
    has no `aria-current`, and on the phone the Sessions navigation still
    shows. Opening "Port services" lists "Root", "Port services", "Bazel rules",
    "Cache builds". Root's "Hide Child Sessions" leaves "Root" alone. Opening
    "Gateway" lists "Solo", "Gateway", "Stitching", "Approve", "Rate limit", and
    then "Stitching" lists "Solo", "Gateway", "Stitching", "Approve",
    "Resolvers", "Rate limit".
  - "Active keeps the rows leading to a live descendant": radio "Active";
    `aurora` lists "Root"; opening it lists "Root", "Port services"; opening
    "Port services" lists "Root", "Port services", "Bazel rules". Opening
    "Gateway" turns its button to "Hide Child Sessions" and lists "Solo",
    "Gateway", "Stitching", "Approve", leaving out the parked "Rate limit". Radio
    "Workspaces" then lists "Gateway"'s family open: "Solo", "Gateway",
    "Stitching", "Approve", "Rate limit".
  - "Archived lists archived families with their children": radio "Archived";
    only `aurora`, listing "Shelved"; opening it lists "Shelved", "Shelved
    kid".

## Implementation plan

1. `src/sidebar.ts`: `SidebarRow`, `SidebarGroup.rows`, `sidebarGroups`'
   `openFamilies`, `toggleFamily`; `src/sidebar.test.ts`.
2. `src/store.ts`: `openFamilies` in `State`, starting empty, and the
   `toggleFamily` method; `src/store.test.ts`.
3. `src/Row.tsx` and `src/Row.module.css`: depth and disclosure.
4. `src/Sidebar.tsx`: `SessionRow`'s new props, `openFamilies`,
   `onToggleFamily`, and `onToggleCollapsed`; `src/App.tsx` wiring.
5. `tests/sidebar.spec.ts`: the "families" describe.
6. Time `sidebarGroups` once in Node (V8, Chromium's engine) on 1,000 sessions
   in 200 families of five with every family open, for the figure in
   `docs/dev/architecture.md`.
7. `make test-web`, then `make compare ONLY="parity-sidebar-families
   parity-sidebar-open parity-sidebar-active"`, reading every side-by-side for
   the children's indents, the chevron after each title, Show and Hide, and the
   waiting paths; check the phone layout in Safari in the iOS Simulator.
8. `docs/dev/architecture.md`, then `make format-docs`.

## Documentation updates

- `docs/dev/architecture.md`, "Web client":
  - Module table: `sidebar.ts` lists "the workspace groups and session rows each
    section lists, their order and depth, which groups are collapsed, and which
    families are open"; the shared components' description reads "selectable
    rows that can open and close the rows beneath them".
  - Owner table: the store also owns the sidebar's open families.
  - "State": replacing the listing on reconnect or switching layouts preserves
    the sidebar's section, collapsed groups, and open families.
  - "Sidebar": the groups are memoized on the listing, section, collapse state,
    and open families, with step 6's figure for 1,000 sessions in families; each
    memoized row takes its session object, its depth, whether its family is
    open, a selected flag, and stable selection and toggle callbacks, so opening
    a family re-renders its row and mounts the rows beneath it.
