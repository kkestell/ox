# Interface reference

Look up keyboard shortcuts, sidebar indicators, composer limits, status
indicators, and notifications here. For step-by-step tasks, see
[Manage sessions](usage.md), [Permissions and Auto mode](permissions.md), or
[Inspect files and changes](files.md).

## Keyboard shortcuts

### Mac menu and navigation

| Action                    | Shortcut | Notes                                                                                  |
| ------------------------- | -------- | -------------------------------------------------------------------------------------- |
| New Session…              | **⌘N**   | Opens a new-session draft                                                              |
| Settings                  | **⌘,**   | Opens Settings (iPhone & OpenRouter tabs)                                              |
| Send                      | **⇧⌘D**  | Sends prompt or creates session from draft                                             |
| Stop                      | **⌘.**   | Interrupts the active turn or waiting approval                                         |
| Allow                     | **⌘↩**   | Approves the front permission card (disabled when reply text is typed)                 |
| Deny                      | **⌘D**   | Denies the front permission card (with typed reply if any) or declines a question form |
| Back (close file preview) | **⌘[**   | Returns from a source preview to the transcript                                        |

### Composer and approval cards

| Context                                   | Key               | Behavior                                                                       |
| ----------------------------------------- | ----------------- | ------------------------------------------------------------------------------ |
| Composer (Mac)                            | **Return**        | Sends the prompt, or accepts the highlighted skill when the skill menu is open |
| Composer (Mac)                            | **Shift+Return**  | Inserts a newline                                                              |
| Composer (Mac)                            | **Up** / **Down** | Moves selection in the open skill menu                                         |
| Composer (Mac)                            | **Tab**           | Accepts the highlighted skill                                                  |
| Composer (Mac & iPhone hardware keyboard) | **Escape**        | Closes the skill menu; when closed and working, stops the session              |
| Composer (Mac)                            | **⌘V**            | Pastes images or image file URLs as attachments; plain text pastes as text     |
| Permission card reply field               | **Return**        | Denies the tool call and sends the typed guidance to the agent                 |
| `AskUserQuestion` **Other** field         | **Return**        | Advances to **Next** or **Submit**                                             |

## Navigation

At desktop widths, the sidebar and Files inspector flank the detail pane. Drag a
column's divider to resize it, and use the header buttons to hide or show
columns. On iPhone, the sidebar and session occupy separate screens. The URL
identifies the selected session; use the browser's Back button to return to the
previous screen.

## Sidebar sections and indicators

### Sections

Switch sections with the segmented toolbar control at the top of the sidebar:

- **Active** (bolt): workspaces with drafts, pinned sessions, or families in
  which at least one session is neither parked nor archived. With none, the
  sidebar reads **No Active Sessions**.
- **Workspaces** (folder, default): all workspaces alphabetically, listing
  drafts, then pinned top-level sessions, then unpinned top-level sessions
  (newest first in each group). Children are ordered oldest first.
- **Archived** (archive box): archived top-level families grouped by workspace.

Click a workspace heading to collapse its group. Active and Workspaces share
that collapse state; Archived has its own.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/sidebar-dark.png">
  <img
    alt="Desktop session list with pinned, running, waiting, unread, background and parked sessions beside No Session Selected"
    src="images/sidebar-light.png"
  >
</picture>

### Session marks

Each session row displays one trailing status mark in priority order:

| Mark                                   | State                              | Meaning                                                                                                         |
| -------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Orange exclamation circle + bold title | Waiting on you (`requires_action`) | A tool approval or `AskUserQuestion` card is waiting; always surfaced even when its parent family is collapsed. |
| Spinner                                | Running (`running`)                | The agent is actively working on a turn.                                                                        |
| Accent speech bubble + bold title      | Unread                             | A top-level session finished a turn since you last read it (children are never marked unread).                  |
| Clock icon                             | Background (`background`)          | Claude Code is idle with background tasks still running.                                                        |
| Compact age (`now`, `4m`, `3h`, `2d`)  | Idle, parked, or archived (read)   | Time since the session was created.                                                                             |
| Document icon                          | Draft                              | Unsent new-session draft with text or attached images.                                                          |

- **Pinned** top-level sessions appear in **bold** above unpinned sessions and
  stay visible in **Active** even when parked.
- **Child sessions** appear indented under their parent with a chevron toggle
  (`Show Child Sessions` / `Hide Child Sessions`) beside any session that has
  children. Families start closed, but waiting descendants and the path to them
  remain visible. The chevron toggles the family without selecting the session.
- Waiting and unread titles shimmer unless reduced motion is enabled. Archived
  rows show only an unread mark or age. Ages update once per minute.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/sidebar-families-ios-dark.png"
  >
  <img
    alt="Phone sidebar with a waiting grandchild visible under two collapsed ancestors"
    src="images/sidebar-families-ios-light.png"
    height="520"
  >
</picture>

## Context menus

Right-click or long-press a row or workspace heading to open its menu.

- **Workspace heading** (Workspaces and Active): **New Session…**, **Remove
  Workspace…** (disabled unless the workspace has zero sessions, including
  archived).
- **Top-level session:** **Pin** / **Unpin**, **Rename…** (1 line, 1–48
  characters), **Archive** / **Unarchive**, **Delete…** (disabled while the
  session has child sessions).
- **Child session:** **Archive** / **Unarchive** (disabled while parent is
  archived), **Delete…** (disabled while it has children of its own). Archive is
  disabled while a session or descendant is running or waiting.
- **Draft row:** **Discard Draft**.

## Composer and attachment limits

| Item             | Limit / behavior                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Prompt text      | At most **1 MiB** (`1,048,576` bytes)                                                                                                  |
| Attached images  | PNG, JPEG, GIF, WebP; at most **10 MiB** total per prompt; image-only prompts supported                                                |
| Image conversion | Mac clipboard TIFF bitmaps convert to PNG; iPhone non-native formats (such as HEIC) convert to PNG or JPEG                             |
| Queued messages  | At most **1** client prompt queued while a turn or approval is active                                                                  |
| Unsent drafts    | Persisted across restarts once non-blank text or images exist; blank drafts are dropped when navigating away                           |
| Skill completion | Triggered by `/` + single token with no whitespace on harnesses with skills enabled (Claude Code); shows up to 6 rows before scrolling |

## Status line: usage and context ring

Beneath the composer, Ox shows two compact indicators when reported by the
harness:

- **Subscription usage (Claude Code only):** shows active usage windows (such as
  `5h 28% 2h 22m · 7d 34% 3d 8h`), refreshed every minute and colored by pace
  against the elapsed share of the window (blue/cyan when under pace, secondary
  on pace, orange/red when over pace).
- **Context window ring (Claude Code and Pi):** a small ring that fills
  clockwise from the bottom showing the percentage of the model's context window
  currently in use. Hover over the ring on Mac to read the exact percentage and
  token window.

## Files inspector limits

- **Mac inspector width:** `200`–`400` pt (default `260` pt).
- **Preview limits:** files must be regular UTF-8 text files inside the
  session's directory, at most **1 MiB**, with no NUL bytes in the first 8,000
  bytes.
- **Omitted entries:** `.git`, `.svn`, `.hg`, `.DS_Store`, and `Thumbs.db`.

## Notifications

On a desktop browser at `localhost` or `127.0.0.1`, the first click or key press
asks for permission to post browser notifications. If granted, Ox posts a
notification when the page is hidden and a session needs your approval or
finishes a turn unread. Clicking it opens that session. Notifications are
withdrawn when read. On every platform, the selected session is marked read
while the page is visible and focused.
