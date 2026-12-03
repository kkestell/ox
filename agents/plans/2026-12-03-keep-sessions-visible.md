# Keep every session and workspace visible

## Goal

`oxd` archives idle session families on a timer, the sidebar hides archived
sessions unless a per-workspace toggle shows them, and workspaces with no shown
session fold into a collapsed group. Remove auto-archive entirely, and have the
sidebar always show every workspace by name and every session, with archived
top-level sessions below the rest of their workspace. Manual archive, unarchive,
and pinning stay. Removing auto-archive resolves #316.

## Related code

- `internal/server/archive.go` — `archive(auto bool)`, `familyIdleLocked`,
  `errNotIdle`, and the `autoArchive` sweep. `familyLocked` stays for
  `unarchiveLocked`.
- `internal/server/server.go` — `Server.archiveAfter`, `quit`/`swept`, `open`'s
  `archiveAfter` parameter, the sweep's start in `open`, and `Close` waiting on
  `swept`.
- `internal/server/session.go` — `session.activeAt`, set in `newSession`, on
  every update but `parked` (`handle` around line 479), and in `adopt`.
- `internal/server/methods.go` — `archiveSession` calls `archive(false)`;
  `setPinnedLocked` sets `activeAt` on unpin.
- `internal/store/store.go` — `Session.ActiveAt`, read by a subquery over
  `events` in `Workspaces`; nothing else reads it.
- `internal/config/config.go`, `default.json` — `AutoArchiveMinutes` and
  `ArchiveAfter`.
- `apple/Sources/OxKit/Sidebar.swift` — `sidebarTree`, `Sidebar` with
  `sections` and `empty`, `sidebar`, `sidebarOrder`, all taking `showArchived`.
- `apple/Sources/OxKit/Store.swift` — `showArchived`, `toggleShowArchived`,
  `sidebar`, `tree`, `sidebarNeighbor`.
- `apple/Sources/Ox/SidebarView.swift` — shared Mac and iPhone sidebar: the
  collapsed empty-workspaces section (`showEmpty`, `emptyHeading`), and
  `WorkspaceMenu`'s Show Archived Sessions toggle.

## Decisions

- **Requirements:** Session order, Workspace order, Pinning sessions, and
  Showing archived sessions change; Archiving idle sessions goes (see
  Requirement changes). Archiving a session and Archived sessions are unchanged.
  The sidebar is derived from the listing on every read, so an archive or
  unarchive moves the row between groups when `session/archived` or
  `session/unarchived` arrives, on every client, including after a reconnect's
  fresh `workspace/list`. Nothing about the request lifecycle changes.
- **Pinning an archived session stays allowed, and does not move it.** `oxd`
  already accepts it (`docs/protocol.md`, `session/pin`) and the menu offers
  it. An archived session sorts by creation time alone, pinned or not, and still
  shows its pin mark; once unarchived, it sits at the top of the unarchived
  group. This needs no code in `oxd` or Ox.app, and refusing it would add a rule
  in both for no gain.
- **Order within a workspace** is built in one place, `sidebarTree`: from
  `listing.order` (oxd's creation order, which `session/created` appends to),
  top-level sessions reversed, then unarchived pinned, unarchived unpinned, and
  archived. Children keep their current grouping under their parent, oldest
  first, archived or not. A child is archived only with its parent or alone, so
  an archived parent's children are all archived and move with it; an archived
  child of an unarchived parent stays under that parent. Hidden sessions (a
  delete in flight) stay left out.
- **Construction:** `Sidebar` reduces to the list of sections, one per
  workspace not hidden, by `byName`, each with its trees, possibly empty. Drop
  the `Sidebar` struct and have `sidebar(_:hidden:)` return `[SidebarSection]`.
  `showArchived` and `showEmpty` are deleted, not defaulted, so no state can
  hide a session or workspace.
- **Workspace menus on the Mac:** every workspace header carries
  `.contextMenu { WorkspaceMenu }`, as the empty workspaces' headers do now. The
  list's `contextMenu(forSelectionType:)` keeps only its session branch: list
  selection tags are session IDs alone (`.tag(node.id)` is the only tag), so its
  workspace branch and the comment about section tags are dead. iPhone headers
  keep their ellipsis menu.
- **Ownership:** removed, not added: the sweep goroutine with `quit`/`swept`,
  `archiveAfter`, and `activeAt` with its store subquery. `Close` no longer
  waits on a sweep. `archive` loses its `auto` parameter and the idle check in
  its critical section; its hold walk is unchanged.

## Check your assumptions

1. **Pinning an archived session.**
   - **Plan:** It stays allowed. The archived session keeps its pin mark but
     sorts among the archived sessions by age; unarchived, it goes to the top.
   - **Alternative:** Hide Pin on archived sessions and have `oxd` refuse it.
     Costs a rule in both, and an archived session pinned before this change
     would show a pin the user cannot set again.
2. **Session order** — old: "Each workspace lists its pinned top-level sessions
   first and then the others, each group newest first, each session followed by
   its child sessions, oldest first; a child's own children follow it the same
   way." New text under Requirement changes.
3. **Workspace order** — old: "The session list shows workspaces by name, those
   showing sessions first and then the rest in one collapsed group, whose
   workspaces keep their menus." New: "The session list shows every workspace by
   name, including those with no sessions."
4. **Pinning sessions** — new text under Requirement changes.
5. **Showing archived sessions** — old: "A workspace's archived sessions are
   hidden until the user shows them from the workspace's menu, a choice that
   lasts until Ox.app quits; shown, they keep their place, marked as archived."
   New: "Archived sessions always show in the session list, marked as archived,
   in the place Session order gives them."
6. **Archiving idle sessions** — removed.

## Test plan

- Order within a workspace, Ox.app (`SidebarTests`): `order` gains archived
  `old(old1)` last; replace `shownArchivedSessionsTakeTheirPlace` with a test
  that an archived top-level session lists below unarchived ones, an archived
  pinned one sorts by age among the archived, an archived child of an
  unarchived parent stays under it, and `sidebarOrder` follows the same order.
  `orderIsTopToBottomWithoutCollapsedChildren` gains `old` at the end.
  `listingFixture` expects the fixture's archived sessions at the bottom.
- Every workspace by name, Ox.app: replace
  `workspacesWithSessionsComeFirstAndEachPartIsByName` with one asserting
  `sidebar` lists all workspaces not hidden by name, empty and archived-only
  ones included.
- Drop the `showArchived` argument from the remaining `SidebarTests` and the
  `StoreTests` navigation tests (`nextAndPreviousSession…`,
  `aSelectionHiddenByACollapse…`).
- Pinning, server: replace `TestAutoArchive` in `internal/server/mcp_test.go`
  with `TestPinning`, built with `newServer`, keeping its pin cases: a pin is
  announced and listed by `workspace/list`, a child's pin and unpin are refused
  without an announcement, and a pin survives a restart on the same store.
- Remove auto-archive cases from `internal/config/config_test.go` (the
  built-in `ArchiveAfter` check, the `auto_archive_minutes` table) and the
  field from every fixture string; `DisallowUnknownFields` covers a leftover
  field. Rename `TestPinnedAndActiveAt` in `internal/store/store_test.go` to
  `TestPinned` and drop its `ActiveAt` events and assertions.
- A look at Ox.app on the Mac: a workspace with no sessions and one with
  archived sessions both list by name, archived rows below, and a right-click
  on any workspace header opens its menu without Show Archived Sessions.

## Implementation plan

1. Config: delete `AutoArchiveMinutes`, its checks, and `ArchiveAfter` from
   `internal/config/config.go`; delete the field from `default.json`; update
   `config_test.go` and `cmd/ox-mcp/main_test.go`.
2. Server: in `archive.go`, delete `autoArchive`, `familyIdleLocked`,
   `errNotIdle`, and `archive`'s `auto` parameter and check; trim its comment;
   drop `activeAt` from `unarchiveLocked`. In `server.go`, delete
   `archiveAfter`, `quit`, `swept`, and `open`'s `archiveAfter` parameter, the
   sweep start, and `Close`'s `quit`/`swept` handling; drop "when each was last
   used" from `mu`'s comment. In `session.go`, delete `activeAt` and its writes.
   In `methods.go`, call `archive()` and drop the unpin `activeAt` write and the
   comment sentence about the auto-archive period. Update every `open` caller in
   the server tests and `newServer`, and `archive(false)` in `mcp_test.go`.
3. Store: delete `Session.ActiveAt` and its subquery and scan in
   `internal/store/store.go`; update `store_test.go`.
4. Replace `TestAutoArchive` with `TestPinning`.
5. OxKit: in `Sidebar.swift`, drop `showArchived` from `sidebarTree`,
   `sidebar`, and `sidebarOrder`, order top-level sessions as decided, replace
   `Sidebar` with `[SidebarSection]` covering every workspace not hidden, and
   update comments. In `Store.swift`, delete `showArchived` and
   `toggleShowArchived` and update `sidebar`, `tree`, and `sidebarNeighbor`.
6. Views: in `SidebarView.swift`, list one section per workspace, delete
   `showEmpty`, `emptyHeading`, and the empty section, put the macOS header
   context menu on every heading, drop the dead workspace branch of
   `contextMenu(forSelectionType:)`, delete the Show Archived Sessions toggle,
   and update the type comment.
7. Update the OxKit tests, then the docs and requirements below.

## Requirement changes

- **Changed: Session order.**
  - Old: "Each workspace lists its pinned top-level sessions first and then the
    others, each group newest first, each session followed by its child
    sessions, oldest first; a child's own children follow it the same way."
  - New: "**Session order.** Each workspace lists its top-level sessions that
    are not archived, pinned ones first and then the others, each newest first,
    and below them its archived top-level sessions, newest first. Each session
    is followed by its child sessions, oldest first, and a child's own children
    follow it the same way; a child archived without its parent stays beneath
    its parent."
- **Changed: Workspace order.**
  - Old: "The session list shows workspaces by name, those showing sessions
    first and then the rest in one collapsed group, whose workspaces keep their
    menus."
  - New: "**Workspace order.** The session list shows every workspace by name,
    including those with no sessions."
- **Changed: Pinning sessions.**
  - Old: "The user pins or unpins a top-level session from its menu. A pinned
    session is marked as pinned and stays pinned through `oxd` restarts."
  - New: "**Pinning sessions.** The user pins or unpins a top-level session from
    its menu. A pinned session is marked as pinned, lists first among its
    workspace's sessions that are not archived, and stays pinned through `oxd`
    restarts and while archived."
- **Changed: Showing archived sessions.**
  - Old: "A workspace's archived sessions are hidden until the user shows them
    from the workspace's menu, a choice that lasts until Ox.app quits; shown,
    they keep their place, marked as archived."
  - New: "**Showing archived sessions.** Archived sessions always show in the
    session list, marked as archived, in the place Session order gives them."
- **Removed: Archiving idle sessions.** Ox no longer archives sessions on its
  own; the user archives them by hand.

## Documentation updates

- `docs/configuration.md`: delete the `auto_archive_minutes` sentence and the
  field from the example.
- `docs/protocol.md`: in `session/archive`, delete the sentence on `oxd`
  archiving on its own; in `session/pin` and `session/unpin`, delete "and keeps
  the session's family from being archived automatically".
- `docs/architecture.md`: delete the **Auto-archive** paragraph; drop `activeAt`
  from the `Server.mu` and Unarchive, Pin, and Unpin rows of the owner table;
  drop "the workspaces whose archived sessions show" from `Store`'s state; in
  Sidebar and transcript, say `sidebarTree` orders all of a workspace's sessions
  as Session order says and delete the `Store.showArchived` sentence.
