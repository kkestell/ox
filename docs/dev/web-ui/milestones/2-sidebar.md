# 2. Session sidebar

The sessions list, its menus, and the dialogs they open.

**Scenes:** `iphone-sidebar`, `parity-archived`, `parity-sidebar-active`,
`parity-sidebar-active-empty`, `parity-sidebar-archived`,
`parity-sidebar-collapsed`, `parity-sidebar-families`, `parity-sidebar-marks`,
`parity-sidebar-open`, `parity-sidebar-priority`, `parity-menu-child`,
`parity-menu-session`.

It builds the shared row, menu, and dialog components that `AGENTS.md`
describes. Dialogs are centered on the desktop; on the phone, confirmations rise
from the bottom.

## Sections and ordering

- Active, Workspaces, and Archived, chosen by the segmented control. Workspaces
  is the default.
- Workspaces sort by name, Finder-style, with ties broken by path.
- Within a workspace: pinned top-level sessions newest first, then other
  top-level sessions newest first. Children sit beneath their parent, oldest
  first.
- Active keeps an unarchived top-level session that is pinned, or where it or
  any unarchived descendant is unread or not parked, along with the rows leading
  to it. Parked unread sessions count; archived sessions do not. A workspace
  with nothing listed drops out. With nothing left, it reads "No Active
  Sessions".
- Archived lists archived top-level families, grouped by workspace.

## Families and workspace groups

- A family is closed until opened. A closed family still shows each waiting
  descendant and the rows on the path down to it. In Active it also shows each
  running or unread descendant and the rows leading to it.
- The family chevron is its own button: it opens and closes without selecting
  the row.
- A workspace group collapses from anywhere on its heading. A heading has no
  chevron when its group lists nothing. Workspaces and Active share collapse
  state; Archived keeps its own. A collapsed workspace in Active still shows
  each running or unread session and the rows leading to it. These visibility
  exceptions do not open the workspace or family: once a session stops running
  and is read, the ordinary section and collapse rules apply again.

## Rows

- A title is one line. When cut short it fades out over its end instead of
  ending in an ellipsis.
- A title is bold when the session is pinned, waiting, or unread.
- Waiting and unread titles shimmer, all in step on one clock, and stop under
  `prefers-reduced-motion`. No other row shimmers.
- One trailing mark per row, the first that applies: waiting, running, unread,
  background, then age. Age reads `now`, `Nm`, `Nh`, `Nd`, `Nw`, or `Ny`, and
  updates every minute. Archived rows show only unread or age. Parked rows look
  idle.

## Menus and dialogs

- Workspace heading: Remove Workspace…, offered only for a workspace with no
  sessions, archived ones included. It confirms with "Remove "X"?" and "The
  folder stays on disk."
- Top-level session: Pin or Unpin, Rename…, Archive or Unarchive, Delete….
- Child session: Archive or Unarchive, Delete…. Unarchive is disabled while the
  parent is archived.
- Delete… confirms with "Delete "X"?", "Any sessions beneath this one will also
  be deleted. You can't undo this action.", Delete, and Cancel.
- Archiving a session whose worktree holds work confirms with "Archive "X"
  anyway?" and "The <reason>. Archiving deletes the worktree and this work. You
  can't undo this action."
- Rename… opens "Rename Session" with a Title field of one line, up to 48
  characters. Rename is disabled while the title is blank.
- Add Workspace, at the foot of the sidebar, asks for "Absolute path on Mac",
  with "Enter the folder's path on the Mac running Ox." Add is enabled only for
  a path starting with `/`.
- A failed action shows an alert with OK.

## Unread and notifications

- The selected session is marked read while the page is visible and focused.
- While the page is hidden, an approval or an unread turn posts a notification,
  withdrawn once read. Clicking it opens that session.

## Decisions made during the build

- An empty Workspaces section reads "No Workspaces", and an empty Archived
  section reads "No Archived Sessions".
- Delete… is enabled for every session, including parents of busy or archived
  sessions.
- Archive is disabled while the session or any session beneath it is working or
  waiting. A refusal from `oxd` for a busy state the sidebar can't see still
  shows the failure alert.
- Deleting the session open on the desktop clears the selection: the detail
  reads "No Session Selected" and the URL names no session.
- Every workspace heading opens its menu. Remove Workspace… is disabled for a
  workspace that has sessions, archived ones included.
- Once Ox accepts a folder from Add Workspace, the sidebar switches to
  Workspaces, where the new workspace shows.
- Notifications post only in a desktop browser at `localhost` or `127.0.0.1`,
  the secure origins the relay serves; every platform marks the selected session
  read.
- A notification posts only while the page is hidden, not while it is visible
  behind another window.
- The first click or key press in Ox asks the browser once for permission to
  notify.
