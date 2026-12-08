# Ox.app UI inventory for the web client

This is the design of Ox.app's Mac and iPhone UI that the web client rebuilds,
with five workstreams that build it in parallel. The transcript and the sidebar
are each their own workstream.

Citations are `file:line` under `apple/Sources/` at commit `d27281b^`, the last
commit with the SwiftUI app; read one with `git show
d27281b^:apple/Sources/<file>`. Two kinds of value come from Apple's UIKit,
AppKit, and Human Interface Guidelines rather than Ox's Swift: the point sizes
behind text styles, and the hex and rgba values of system colors.

Icons come from Lucide, which the earlier web client used. SF Symbols are
licensed only for apps on Apple platforms. §6 maps each SF Symbol Ox.app uses to
its Lucide icon.

## 0. Scope rules

- **Web-only features kept:** URL routing to a session, and the lost-connection
  reload dialog. Every other old web feature Ox.app lacks is dropped: tabs,
  Changes/hunks, pull requests, Reveal, Copy menus, Markdown preview, wrap
  toggle, per-file counts, deleted-file rows, Working… row.
- **Layout switch:** the Mac layout at desktop widths, the iPhone layout at
  phone widths. A breakpoint near 700px stands in for SwiftUI's compact size
  class (`Ox/TranscriptView.swift:917`).
- **Fonts:**
  - Text: `-apple-system, system-ui`, which is SF Pro on Apple devices, drawn
    from the local font rather than shipped.
  - Code: `ui-monospace` (SF Mono).

**Text styles in points** (Apple's defaults):

| Style       | Mac     | iPhone      |
| ----------- | ------- | ----------- |
| title2      | 17      | 22          |
| title3      | 15      | 20          |
| headline    | 13 bold | 17 semibold |
| body        | 13      | 17          |
| callout     | 12      | 16          |
| subheadline | 11      | 15          |
| footnote    | 10      | 13          |
| caption     | 10      | 12          |

**Code fonts:** 13pt for code blocks and files, 12pt for shell commands and
output, on both platforms. The iPhone gets there with footnote and caption mono,
the Mac with body and callout mono (`Ox/CodeText.swift:47-53`, #487).

**System colors** (Apple's values, light / dark):

| Color            | iOS                                        | macOS, where it differs |
| ---------------- | ------------------------------------------ | ----------------------- |
| accent / blue    | #007AFF / #0A84FF                          | —                       |
| orange           | #FF9500 / #FF9F0A                          | —                       |
| red              | #FF3B30 / #FF453A                          | —                       |
| green            | #34C759 / #30D158                          | #28CD41 / #32D74B       |
| cyan             | #32ADE6 / #64D2FF                          | —                       |
| label            | #000 / #FFF                                | —                       |
| secondary label  | rgba(60,60,67,.6) / rgba(235,235,245,.6)   | black .5 / white .55    |
| tertiary label   | rgba(60,60,67,.3) / rgba(235,235,245,.3)   | black .26 / white .25   |
| quaternary label | rgba(60,60,67,.18) / rgba(235,235,245,.16) | black .1 / white .1     |
| fill.secondary   | rgba(120,120,128,.16) / .32                | —                       |
| fill.tertiary    | rgba(118,118,128,.12) / .24                | —                       |
| fill.quaternary  | rgba(116,116,128,.08) / .18                | —                       |
| separator        | rgba(60,60,67,.29) / rgba(84,84,88,.6)     | black .1 / white .1     |

**Glass:** wherever Ox uses `.glassEffect(.regular)`, the web uses
`backdrop-filter: blur(~20px) saturate(180%)`, a translucent surface fill, a 1px
inner highlight and a soft shadow.

## 1. Window and navigation (Mac layout)

- **Columns:** sidebar | detail | inspector.
  - Sidebar column: min 220, ideal 280 (`Ox/ContentView.swift:103`).
  - Inspector: min 200, ideal 260, max 400 (`Ox/TranscriptView.swift:62`).
  - Both columns resize with a drag handle.
- **Toolbar:**
  - Sidebar column: an icon-only segmented control with three segments
    (`Ox/SidebarView.swift:23-28, 107-117`):
    - `bolt` = Active
    - `folder` = Workspaces
    - `archivebox` = Archived (`Ox/SidebarView.swift:218-224`)
  - Window: New Session `square.and.pencil` (`Ox/ContentView.swift:118`) and a
    Files toggle `folder` at the trailing edge (`Ox/TranscriptView.swift:48`).
  - While a file shows, a leading Back button `chevron.left`, bound to ⌘[
    (`Ox/TranscriptView.swift:35`).
  - The title is the session label, "New Session" or "Ox".
- **Sidebar bottom bar** (`Ox/SidebarView.swift:62-75`):
  - A borderless `plus` button (Add Workspace) with padding 10.
  - Beside it, a "Reconnecting to oxd…" label in callout secondary with
    `bolt.horizontal.circle`, shown only while the link is down
    (`Ox/SidebarView.swift:192-198`).
- **Sidebar background:** one color from the window's top edge down
  (`Ox/SidebarView.swift:48-50`).
- **Selection:** the selected row draws gray, not accent, because the table
  never takes focus (`Ox/SidebarView.swift:618+`, #380).
- **Empty and failure states**, centered (`Ox/TranscriptView.swift:196-205`):
  - "No Session Selected" with `bubble.left.and.bubble.right`.
  - "Can't Load Session" with `exclamationmark.triangle`.
  - "Can't Connect to oxd".
- **Dialogs** (`Ox/ContentView.swift:37-69`):
  - Confirmation, title "Delete "X"?" with message "You can't undo this
    action.", destructive Delete and Cancel.
  - Confirmation, title "Remove "X"?" with message "The folder stays on disk."
  - Confirmation, title "Archive "X" anyway?" with message "The <reason>.
    Archiving deletes the worktree and this work. You can't undo this action."
  - Alert "Rename Session" with a Title field; Rename is disabled while the
    title is blank.
  - Failure alert with OK.
  - On the Mac these are centered alert sheets; on iPhone the confirmations are
    bottom action sheets.
- **Add Workspace:** the web uses the iPhone form everywhere, since browsers
  have no folder panel. An alert with the field "Absolute path on Mac", Add
  enabled only for a path starting with `/`, and the message "Enter the folder's
  path on the Mac running Ox." (`Ox/ContentView.swift:26-36`).
- **Settings:** a window 420 wide with a grouped form and two tabs
  (`Ox/SettingsView.swift:13-21, 67-69`):
  - iPhone `iphone`: a 200×200 QR code, the explanatory text, and "Unpair All
    iPhones…" behind a destructive confirm (`Ox/SettingsView.swift:174-188`).
  - OpenRouter `key`: a SecureField with placeholder `sk-or-v1-…`, Save, a
    masked `••••••••••••` row and Remove (`Ox/SettingsView.swift:100-115`).

## 2. iPhone navigation stack (phone layout)

- **Stack:** sidebar (root) → session or draft → Files → file. Every title is
  inline (`Ox/ContentView.swift:80`, `Ox/TranscriptView.swift:65-80`).
- **Leaving the stack:** New Session and an external selection jump to the
  detail. A change of selection resets the file route.
- **Sidebar toolbar:**
  - The segmented control is the principal (centered) item.
  - Top-trailing: `gearshape` and New Session `square.and.pencil`
    (`Ox/ContentView.swift:83-90`).
  - Bottom bar: Add Workspace `folder.badge.plus`, then the reconnecting status
    (`Ox/SidebarView.swift:80-93`).
  - The gear opens Connection in Ox.app, which has no meaning for the web. The
    web gear should open Settings.
- **Session top bar:** a trailing Files `folder` link
  (`Ox/TranscriptView.swift:75`).
- **Detail:** the reconnecting label sits as a top inset.
- **Rows:** no navigation chevrons on sidebar rows
  (`Ox/SidebarView.swift:391-392`).
- **URL routing:** maps to this stack, with `#session` and history entries for
  the Files and file levels.

## 3. Sidebar spec (workstream B)

### PRs that define the current design

#340, #391, #434, #439, #443, #444, #472 (Active part), #502, #503, #504.

**Superseded:**

- #340's "N More Workspaces" group → #347 → #380 (sections).
- #347's archived-below-in-workspace → #380 Archived section.
- #349 Older group → #358, removed.
- #351 dots → #390 icons → #503 one trailing mark.
- #358 stacked groups → #380 one section at a time.
- #339 hover "+" on headings and #358 compose button → removed by #380. New
  Session… is in the heading's menu.
- #380 children shown by default → #503 closed by default.
- #390 leading pin → #443 bold title.
- #390 green clock → #472 gray clock.
- #390 parked `sleep` icon → #503, parked looks idle.
- #434 and #443 leading unread dot → #503 trailing bubble.
- #472 orange leading dot → #503 trailing exclamation.
- #503 Mac top-workspace bar → #504, removed.
- #443 composer shrink → #490, removed.

### Ordering

- **Sections:** Active, Workspaces, Archived; Workspaces is the default
  (`OxKit/Sidebar.swift:57`, `OxKit/Store.swift:269`).
- **Workspaces:** by name with Finder-style comparison, ties broken by path
  (`OxKit/Sidebar.swift:5`).
- **Within a workspace** (`OxKit/Sidebar.swift:92`):
  1. Drafts, newest first.
  2. Pinned top-level sessions, newest first.
  3. Other top-level sessions, newest first.
  4. Children beneath their parent, oldest first.
- **Active:** keeps a top-level session that is pinned, or where it or any
  descendant is neither parked nor archived, together with its path. Workspaces
  with no draft and no listed session drop out. The empty text is "No Active
  Sessions" (`OxKit/Sidebar.swift:30, 215, 234`; #361, #472).
- **Archived:** archived top-level families, grouped by workspace
  (`OxKit/Sidebar.swift:111-113`).

### Families

- Closed until opened. A closed family still shows each waiting descendant and
  the rows on the path down to it (`OxKit/Sidebar.swift:36, 201`; #503).
- The chevron is its own button: it toggles without selecting the row (#439).
- Animation: 0.3s ease-in-out to open, 0.225s to close
  (`Ox/SidebarView.swift:121-126, 177-182`).
- Workspace groups collapse by clicking anywhere on the heading. Workspaces and
  Active share collapse state; Archived keeps its own
  (`OxKit/Sidebar.swift:68`).

### Workspace heading

- Subheadline semibold, secondary, then a secondary chevron with 6pt spacing
  (`Ox/SidebarView.swift:160-161, 322-328`).
- 4pt bottom padding on the Mac.
- No chevron when the group lists nothing.
- Its context menu holds New Session… and Remove Workspace….

### Session row (`Ox/SidebarView.swift:514-590`)

**Layout:** `[indent][title (fading)][6][family chevron] … [12][mark, min 16
wide, trailing]`.

- Indent per level: 20 on the Mac, 24 on iPhone (`:413/415`).
- Children's titles are callout, one size down (`:406`).
- The trailing column is 16 wide (`:456`).

**Title:**

- One line. When cut short it fades over its last 24pt instead of an ellipsis
  (`:596-614`).
- Bold when the session is pinned, waiting or unread (`:537`).

**Shimmer** on waiting and unread titles (`:460-497`):

- A band of the secondary color sweeps primary → secondary → primary across the
  title.
- Band half-width 30% of the title, sweep 1.4s with smoothstep easing, then a
  1.2s pause.
- All rows share one clock, so they sweep together.
- Off under `prefers-reduced-motion`.

**Mark priority**, one mark per row (`OxKit/Sidebar.swift:129`):

1. Waiting: `exclamationmark.circle.fill`, orange.
2. Running: a spinner, small on the Mac, regular on iPhone (`:572-574`).
3. Unread: `bubble.left.fill`, accent.
4. Background: `clock`, secondary.
5. Age: subheadline, monospaced digits, secondary, updated every minute. Values
   `now`, `Nm`, `Nh`, `Nd`, `Nw`, `Ny` (`OxKit/Sidebar.swift:143`).

Archived rows show only unread or age. Parked rows look idle (`:554-567`).

**Draft row:** the fading first line of the prompt, then `doc` in secondary in
the mark column (`:442-446`).

**Rows and spacing:**

- iPhone: rows at least 44pt, compact section spacing, no separators, no row
  backgrounds, zero vertical insets (`:45-46, 362-368, 396`).
- Mac: list starts 8pt below the toolbar (`:35-40`).

**Menus** (`:247-286`):

- Top-level session: Pin/Unpin, Rename…, Archive/Unarchive, Delete….
- Child: Archive/Unarchive and Delete only.
- Draft: Discard Draft.

**Unread and notifications:**

- Unread comes from `unread` and the `session/unread` / `session/read` events.
- `mark_read` is sent while the session is selected and the page is visible and
  focused (`OxKit/Store.swift:279-284`).
- Notices fire for an approval or an unread turn while the page is hidden, and
  are withdrawn once read (`OxKit/Store.swift:146-170`, `Ox/Notifier.swift`).

**Keys:** Previous/Next Session moves through the visible rows
(`OxKit/Store.swift:666-676`).

## 4. Transcript spec (workstream C)

### PRs that define the current design

#331, #363, #397, #442, #458, #487, #492, #505, plus direct commits 29fdfd9
(every row, no work groups), a733f89 (tree-sitter, GitHub colors), 0ee48e2
(reasoning spaced like replies), 246bbd4 (soft bottom edge) and 31574f4 (no
scrolling of content that fits).

**Superseded:**

- 4fbdafa leading chevron on reasoning → #505.
- #339 message bubbles → #505 From:/To: rows. #339's prompt bubbles remain.
- #351 tool dots → #505 symbols.
- #370 SwiftUI scroll anchors and #440 rebuilding the scroll view on reload →
  #458's Follow + Window.
- 9c46b71 backdrop fade → 1102795 hard edge → 246bbd4 soft edge (current,
  `Ox/TranscriptView.swift:371`).
- #443 composer shrink → #490, removed.

### Column

- Content capped at 800 wide, centered, padding 20
  (`Ox/TranscriptView.swift:364-366`).
- Text is selectable.
- Soft bottom scroll edge under the composer. The system top edge blurs content
  under the toolbar (#370).

### Vertical gaps above a row (`Ox/TranscriptView.swift:484-492`)

| Pair                                    | Gap                              |
| --------------------------------------- | -------------------------------- |
| Prompt or received message → its images | 8                                |
| Reply chunk → reply chunk               | 10                               |
| Tool → tool (neither a sent message)    | 6                                |
| Anything else                           | 20                               |
| Queued items                            | 20, or 0 at the top (`:355-360`) |
| First row, or blank reply tail          | 0                                |

### Row types (`Ox/TranscriptView.swift:536-611`)

- **Prompt:** Markdown in a bubble on the trailing edge.
  - Padding 14×10, radius 18, fill.secondary.
  - At most 75% of the width; full width on iPhone (`:909-950`).
- **Prompt images:** trailing-aligned. Each fits 240×160 with radius 4, loaded
  lazily via `session/image`, and opens full size (Quick Look in Ox; a lightbox
  on the web) (`Ox/ImageViews.swift:85-170`; #442). A 56×56 spinner shows while
  loading.
- **Reply:** Markdown chunks.
- **Reasoning:**
  - `brain` + first line, all secondary.
  - One line: shown whole, no chevron.
  - Longer: truncated to one line with a trailing chevron. Opens to Markdown
    indented past the icon (`:553-594`).
- **Tool:**
  - Status icon, then the label in medium weight, then the summary in callout
    mono, secondary, one line, truncated. Spacing 6 (`:651-662`).
  - Status icon (`:784-808`):
    - Running: a spinner in the icon's box.
    - Waiting: the symbol in orange.
    - Done: the symbol in secondary.
    - Failed: `exclamationmark.triangle.fill` in red.
    - Stopped: the symbol in tertiary.
  - Every icon takes the width of `terminal`, so labels line up (`:811-818`).
  - Tool images indent past the icon (`:597-606`).
- **Shell tool:** a trailing chevron. Opens to a box with radius 8 and
  quaternary at 50% (`:620-700`):
  - Command: smallCode, padding 10.
  - Output: below a divider, secondary, no wrapping, scrolls sideways.
- **Received message or report:**
  - `envelope` (secondary) + "From: <label>" in medium weight.
  - Below the header, the first line in secondary, indented past the icon. A
    chevron if it is longer; opening shows the full Markdown in secondary
    (`:840-895`).
- **Sent message:** the same layout with "To: <label or ID>". The icon is the
  send tool's status icon. A failed or stopped send shows as an ordinary tool
  row (`:821-838`; `OxKit/Transcript.swift` `sentMessage`).
- **Error:** `exclamationmark.triangle.fill` + text, in red (`:609`).
- **Queued input:** the rows it will become, at 50% opacity, Markdown rendered
  (`:723-768`; #331).
- **Disclosures:** no press highlight (`:898-907`). An opened row's text stays
  out of its header's hit area.

**Tool labels and symbols** (`OxKit/Wire.swift:1167-1207`):

- Ur and Pi tools take their Claude Code names: shell/bash→Bash, read→Read,
  edit→Edit, write→Write, grep→Grep, find→Glob, ls→LS, view_image→View.
- Ox's MCP tools show in PascalCase.

| Label                                | Symbol                 |
| ------------------------------------ | ---------------------- |
| Bash                                 | terminal               |
| Read                                 | doc.text               |
| Edit                                 | pencil                 |
| Write                                | square.and.pencil      |
| Grep                                 | magnifyingglass        |
| Glob, LS                             | folder                 |
| View                                 | photo                  |
| WebFetch, WebSearch                  | globe                  |
| Skill                                | sparkles               |
| AskUserQuestion                      | questionmark.bubble    |
| TodoWrite                            | checklist              |
| SendMessage                          | paperplane             |
| ReadSession                          | text.bubble            |
| ListSessions, ListModels             | list.bullet            |
| CreateSession, CreateTopLevelSession | plus.bubble            |
| Archive/UnarchiveSession             | archivebox             |
| anything else                        | wrench.and.screwdriver |

**Summary field order** (`OxKit/Wire.swift:1174-1219`): a tool-specific field
first (Bash→description, send_message→text, create_session→title), then command,
file_path, path, pattern, url, query, prompt, description, skill, name, then the
remaining keys alphabetically. First line only, at most 120 characters.

### Markdown (`Ox/MarkdownView.swift`, `OxKit/Markdown.swift`)

- **Blocks:** spacing 10 between blocks.
- **Headings:** h1 = title2 bold, h2 = title3 bold, h3 and below = headline.
- **Lists:** items 4 apart, marker in secondary; bullets alternate • / ◦ by
  depth; each level indents 18.
- **Code:** scrolls sideways, padding 10, radius 6, fill.quaternary, 13pt mono.
- **Quote:** a 3pt tertiary bar, 10pt gap, text in secondary.
- **Table:** grid with 14 horizontal and 6 vertical spacing, semibold header
  row, divider below it.
- **Rule:** a divider.
- **Chunking:** a chunk ends at a blank line followed by a non-indented line
  that is not a list item or quote, outside a fence
  (`OxKit/Markdown.swift:29-33`).
- **Nesting caps:** 16 quote levels and 16 list levels.
- **Inline content:** inline styles and links only; images show their alt text.

**Code highlighting:** tree-sitter grammars for Swift, Go, Python, JS, TS, TSX,
JSON, Bash, Rust, C, C++, HTML, CSS, Ruby, Java, YAML and TOML (a733f89). GitHub
Primer colors, light / dark (`OxKit/Syntax.swift:180-203`):

| Captures                   | Light   | Dark    |
| -------------------------- | ------- | ------- |
| comment                    | #59636e | #9198a1 |
| keyword, operator          | #cf222e | #ff7b72 |
| string                     | #0a3069 | #a5d6ff |
| number, constant, property | #0550ae | #79c0ff |
| function                   | #6639ba | #d2a8ff |
| type, module               | #953800 | #ffa657 |
| tag, escape, regex         | #116329 | #7ee787 |

### Following and anchoring

**Follow states** (`OxKit/Follow.swift`): following, displaced, scrolling, held,
away.

- "At bottom" means within 8pt (`:129`).
- While following, any change that leaves the view off the bottom scrolls it
  back.
- A user scroll that ends above the bottom → away.
- An upward jump with no scroll gesture, such as the iPhone status-bar tap →
  displaced, then away on a second move or on reaching the top (#397).
- Opening a disclosure → held, so the view doesn't jump.
- Away returns to following on a scroll toward the bottom, or a content change,
  that brings the bottom into view. A resize alone doesn't count.
- Content shorter than the view never scrolls (31574f4).

**Return to bottom:**

- The button `arrow.down.circle.fill`, title size, hierarchical rendering, 16pt
  from the bottom-trailing corner, shown while held or away
  (`Ox/TranscriptView.swift:407-419`).
- The user's own send or answer always returns to the bottom; other clients'
  actions don't (#363).
- Scroll position and opened rows survive a reconnect.

**Window** (`OxKit/Window.swift`):

- The newest rows are laid out exactly, minimum 12 on the Mac and 200 on iPhone
  (`Ox/TranscriptView.swift:335`), growing to at least 1.5 viewports.
- While away, the first laid-out row is held fixed.
- A scroll that ends in the upper half extends the window by 200 rows and
  compensates scrollTop, so the rows in view don't move (#458).
- The view opens at the bottom.

## 5. Composer, approvals, new session (workstream D)

PRs: #334, #337, #341, #343, #384, #441, #479, #490, #491, #506. #350 is
superseded by #479.

- **Box:**
  - Width capped at 800, padding 12 on the sides and top
    (`Ox/ComposerView.swift:76-78`).
  - Glass, radius 18 on the Mac and 24 on iPhone; padding 10 / 12 (`:120-123,
    462-470`).
- **Box contents, top to bottom:**
  1. The front approval card, then a divider.
  2. Attachment thumbnails: 56pt squares, radius 6, remove button
     `xmark.circle.fill` drawn white on 60% black (`Ox/ImageViews.swift:18-66`).
  3. The editor: body size, grows from 1 to 8 lines, padding 5×4 (`:140-158`).
  4. The bottom row, spacing 12, at least as tall as the action button: attach
     button at title3 in primary, then the settings menu.
- **Action button** at the bottom-trailing corner, 26pt on the Mac and 32 on
  iPhone, scaling with text size:
  - `arrow.up.circle.fill` or `stop.circle.fill`, white glyph on the accent
    color (`:186-206`).
  - It is Stop only while the session works and the draft is blank.
  - Right-click or long-press opens a menu with Stop.
- **Composer error:** above the box, callout red with
  `exclamationmark.triangle.fill`.
- **Archived session:** the box at 50% opacity and disabled, with a centered
  prominent glass Unarchive button over it (`:94-102`).
- **Settings label:** harness icon, model in semibold primary, effort in
  secondary, spacing 5, a mini spinner while a change is pending (`:346-360`).
  - Harness icons are 13pt on the Mac, 16 on iPhone: Claude mark #D97757, Ur a
    primary-color ring with stroke 0.19×size, Pi mark
    (`Ox/HarnessIcon.swift:8-37`).
  - The menu holds Model, Effort (enabled only with 2+ efforts) and Permission
    Mode. Changes are allowed in any state (#491).
  - For a draft, the Model picker is sectioned by harness (`:386-407`).
- **Skill menu:** grows out of the box's top as one glass surface
  (`Ox/SkillMenu.swift`, #441).
  - Radius 14 on the Mac and 20 on iPhone. Rows padding 8×5, highlight is accent
    at 20% with radius 8.
  - Command in body mono semibold, argument hint in secondary, description in
    callout secondary.
  - Up to 6 rows before scrolling, rows 40 / 50 tall.
- **Status line:** outside and below the glass, caption with monospaced digits,
  secondary, trailing-aligned, holding one line's height even when empty
  (`:213-229`).
  - Usage entries like `5h 28% 2h 22m`, separated by a tertiary `·` with
    spacing 8.
  - The percentage is colored by pace: very under = blue, under = cyan, over =
    orange, very over = red. Remaining time in tertiary. "<w> reset" after a
    reset (`:259-296`).
  - Context ring: 11pt diameter, 2pt stroke, quaternary track, secondary fill,
    starting at 6 o'clock and running clockwise. Hover gives "N% of W tokens
    used" (`:233-255`).
  - The status line is hidden for archived sessions.
- **Permission card:**
  - "Allow <Tool>?" in headline.
  - The call box: radius 8, quaternary at 50%, padding 10; subject in callout
    mono secondary, detail in body mono; scrolls past 160pt
    (`Ox/ApprovalsView.swift:82, 132-151, 138`).
  - Card padding 6, buttons 12 below the content.
  - Mac row: reply field (rounded border), then Deny and Allow, Allow prominent.
  - iPhone row: glass buttons first, then the field as a fill.tertiary capsule
    at least 36 tall (`:88-128`).
  - Control size large on the Mac, regular on iPhone (`:349-351`).
- **Question form:**
  - Header uppercase, caption medium, secondary; question in headline.
  - Option rows: padding 10×7, radius 8; chosen = accent at 15% with an accent
    `checkmark`, otherwise quaternary at 50% with a tertiary checkmark.
  - "N of M" in secondary; options scroll past 300pt (`:189-235, 289-335`).
- **Draft rows**, above the composer (`Ox/TranscriptView.swift:244-299`):
  - Spacing 12, padding 12 on top and sides, width capped at 800.
  - Each row: a 24pt-wide icon, the title, then `chevron.up.chevron.down` at
    caption size, all in secondary.
  - Workspace row (`folder`): an inline picker, a divider, then "Add Workspace…"
    `folder.badge.plus`.
  - Worktree row, only when `workspace/get` reports a repository: New Worktree
    `arrow.triangle.branch` or Work Locally `laptopcomputer`.
- **Keys:** the full shortcut list is in `docs/interface.md`.
  - ⌘N, ⌘D and ⌘[ are taken by browsers and need web substitutes.
  - On iPhone, Return inserts a newline (`Ox/PromptEditor.swift`).

## 6. Files inspector (workstream E)

PRs: #481, #504, plus 1bc4f87 and c3c91c3.

- **Layout:** the tree is a sidebar list laid out like the sessions list,
  indenting by `childIndent` per level (`Ox/FilesView.swift:10-26`).
- **Rows:** folder and file names fade when cut short and are colored by status:
  added green, modified orange, deleted red. The `folder` / `doc` icon is
  secondary. A folder's chevron follows its name (`Ox/FilesView.swift:155-175`).
- **Header:** `arrow.triangle.branch` with the branch (middle-truncated,
  secondary), then `+N` in green and `−N` in red, in subheadline semibold with
  monospaced digits (`Ox/FilesView.swift:186-215`).
  - Mac: the header is the first row.
  - iPhone: it is the section header, rows are 44pt, and the title is "Files".
- **File view:**
  - Mac: replaces the transcript. Title is the file name, subtitle the
    containing folder. Lines unwrapped, inset 12×16, scrolls both ways
    (`Ox/SourceView.swift:23-30`).
  - iPhone: pushed onto the stack.
  - Failure: "Can't Open File".

**Symbol → Lucide mapping:**

| SF Symbol                     | Lucide                  |
| ----------------------------- | ----------------------- |
| terminal                      | terminal                |
| doc.text                      | file-text               |
| doc                           | file                    |
| pencil                        | pencil                  |
| square.and.pencil             | square-pen              |
| magnifyingglass               | search                  |
| folder                        | folder                  |
| folder.badge.plus             | folder-plus             |
| photo                         | image                   |
| globe                         | globe                   |
| sparkles                      | sparkles                |
| questionmark.bubble           | message-circle-question |
| checklist                     | list-checks             |
| paperplane                    | send                    |
| text.bubble                   | message-square-text     |
| list.bullet                   | list                    |
| plus.bubble                   | message-square-plus     |
| archivebox                    | archive                 |
| wrench.and.screwdriver        | wrench                  |
| brain                         | brain                   |
| envelope                      | mail                    |
| exclamationmark.triangle.fill | triangle-alert          |
| exclamationmark.circle.fill   | circle-alert (filled)   |
| bubble.left.fill              | message-circle (filled) |
| clock                         | clock                   |
| bolt                          | zap                     |
| chevron.right                 | chevron-right           |
| chevron.left                  | chevron-left            |
| chevron.up.chevron.down       | chevrons-up-down        |
| arrow.down.circle.fill        | circle-arrow-down       |
| arrow.up.circle.fill          | circle-arrow-up         |
| stop.circle.fill              | circle-stop             |
| arrow.triangle.branch         | git-branch              |
| laptopcomputer                | laptop                  |
| gearshape                     | settings                |
| xmark.circle.fill             | circle-x                |
| checkmark                     | check                   |
| bubble.left.and.bubble.right  | messages-square         |
| key                           | key                     |
| iphone                        | smartphone              |

Lucide names change between versions, so check each against the pinned version.

## 7. Workstreams

**Prerequisite, done in the restore session before the split.** It owns the
files every workstream would otherwise contend for:

- `protocol.ts` covering the current protocol.
- Connection and store skeleton.
- `theme.css`: the type scale per layout, system colors as light/dark custom
  properties, a glass mixin, radii.
- `Icon.tsx` with the §6 mapping.
- Shared `Menu`, `ContextMenu`, `Alert`, `ConfirmationDialog` and `Spinner`
  primitives.
- `SessionView.tsx` split into `Transcript.tsx` and `SessionComposer.tsx`.

Each workstream then adds its own CSS file.

| Workstream                                   | Owns                                                                                                                                                                                                                                  | Ports from                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Shell & navigation**                    | `App.tsx`, `Panels.tsx` (resizable columns), new `Toolbar.tsx`, `PhoneStack.tsx`, `Settings.tsx`, `routes.ts`, `keys.ts`, lost-connection dialog. Deletes `TabArea`, `TabPicker`, `tabs`, `PullRequests`, `Changes`                   | `Ox/ContentView.swift`, `Ox/TranscriptView.swift:1-240` (DetailView, SessionContent), `Ox/SettingsView.swift`, `OxKit/Pairing.swift`, `OxKit/QRCode.swift`, `Ox/Commands.swift`, `Ox/iOSApp.swift` (stack only)                                                                                                                                                               |
| **B. Sidebar** (§3)                          | `Sidebar.tsx`, the sidebar slice of `ox.tsx`, `notify.ts`                                                                                                                                                                             | `OxKit/Sidebar.swift`, `Ox/SidebarView.swift`, Store (section, collapsed, openFamilies, sidebarNeighbors, frontmost/markRead, canArchive/familyFree, confirmation, renaming, Notice), `Ox/Notifier.swift`                                                                                                                                                                     |
| **C. Transcript** (§4)                       | `Transcript.tsx`, `snapshot.ts` (rewritten as the Transcript.swift reducer), `toolInput.ts`, `Markdown.tsx`, `markdownIt.ts`, `highlight.ts`, `follow.ts`, `window.ts`, `Images.tsx`                                                  | `OxKit/Transcript.swift`, Wire.swift tool tables, `OxKit/Markdown.swift`, `OxKit/Syntax.swift`, `OxKit/Follow.swift`, `OxKit/Window.swift`, `Ox/TranscriptView.swift:312-950`, `Ox/MarkdownView.swift`, `Ox/CodeText.swift`, `Ox/ImageViews.swift`                                                                                                                            |
| **D. Composer, approvals, new session** (§5) | `SessionComposer.tsx`, `Composer.tsx`, `Attachments.tsx`, `ApprovalRequest.tsx`, `NewSessionView.tsx` (DraftRows), `SettingsFields.tsx`, `Usage.tsx`, `sessionControl.ts`, `drafts.ts`, `skills.ts`, `approval.ts`, `HarnessIcon.tsx` | `OxKit/Chat.swift`, `OxKit/ApprovalDraft.swift`, `OxKit/ToolInput.swift` (Approval), `OxKit/SkillCompletion.swift`, `OxKit/Attachment.swift`, `OxKit/NewSession.swift`, `OxKit/DraftFolder.swift`, Store (settingMenus, canSend/canStop/isWorking, front/allow/deny, create), `Ox/ComposerView.swift`, `Ox/ApprovalsView.swift`, `Ox/SkillMenu.swift`, `Ox/HarnessIcon.swift` |
| **E. Files** (§6)                            | `FileTree.tsx`, `FileView.tsx`                                                                                                                                                                                                        | `OxKit/Files.swift`, Store (refreshFiles, changesFiles, setExpanded, showFile), `Ox/FilesView.swift`, `Ox/SourceView.swift`                                                                                                                                                                                                                                                   |

The only remaining overlap is A mounting the views of B through E.

**oxd and protocol notes:**

- The restored relay still reads `web_address` from config, which oxd now
  refuses. Either oxd accepts the key again or the relay takes only its flag.
- Nothing else in this spec needs a protocol change.
