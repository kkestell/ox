# Functional requirements: detail that belongs to the code

## Scope

`docs/functional-requirements.md` at `bd15f76`, all 575 lines, checked against
the rule in `AGENTS.md` under Documentation: a requirement states what the user
would report broken, and leaves to the code and tests "the values a designer or
maintainer could change without the user calling it a regression, such as
sizes, breakpoints, colors, placement, catalogs, protocol names, and internal
states."

Kept as requirements: limits the user hits (10 MiB images, 1 MiB prompts and
files, 50 pull requests per account), data-safety rules (worktree deletion
refusals, socket safety), security boundaries (Markdown sanitizing, web
access), and orderings the user depends on.

## Cause

`ox-plan` step 13 tells a plan to change the requirements whenever a change
"adds, alters, or removes behavior the user can observe". Every pixel is
observable, so each UI plan writes its rendering into the doc, and the user
approves it one requirement at a time. The narrower test in `AGENTS.md` (would
the user call it a bug, excluding placement, colors, and values) is not in the
skill. Proposed: replace "behavior the user can observe" in step 13 with the
`AGENTS.md` test, and have the plan state what it leaves to the code.

## Findings

Each finding gives the proposed text. A requirement absent from this list
stays as it is.

### Layout (the worst section)

Nearly all of **Panel toggles**, **Tabs**, **Splitting tab groups**, **Tab
actions**, and **Narrow screens** is placement: which strip holds which icon,
where the Files button sits when the panel is open versus closed, which group a
new tab lands in, which menu shows a folder beside a name. **Tab actions**
restates **Word wrap** and **File view modes**. **Resizing panels** restates the
last sentences of **Splitting tab groups**.

- **Panel toggles** → replace with: **Side panels.** The user shows and hides
  the left panel, switching it between Sessions and Pull requests, and the
  Files panel, and can see which is showing.
- **Tabs** → **Tabs.** Each session and draft has a chat tab that cannot be
  closed, and opens files, the Changes view, and transcript images as tabs
  beside it. Opening something already open shows its tab, and opening a tab
  never hides the chat when there is room to keep it in view. Each session and
  draft keeps its tabs through switching views and reconnecting, a draft's tabs
  carry to the session it creates, and reloading resets them.
- **Splitting tab groups** → **Splitting tab groups.** On a wide screen the user
  splits the tab area by dragging a tab or a file from the file tree, and moves
  tabs between groups. A group whose last tab closes disappears.
- **Tab actions** → delete; **Word wrap** and **File view modes** own it.
- **Resizing panels** → keep, and drop the restatement from **Splitting tab
  groups** above.
- **Layout through navigation** → drop the default list ("the Files panel shown
  on a wide screen, the Sessions view showing, only chat tabs"); keep "Reloading
  the page restores the default layout."
- **Narrow screens** → **Narrow screens.** On a narrow screen the page shows
  one tab at a time, with a way to pick among and close the session's tabs, and
  the side panels open over the page and close when the user picks something in
  them or taps outside. Switching between narrow and wide keeps the tabs. When
  the URL names no session, the page opens on the session list.
- **Chat status behind other tabs** → drop "On a narrow screen the tab picker
  carries the mark."
- **Touch screens** → **Touch screens.** On a touch screen everything can be
  tapped, nothing needs hover, focusing a text field does not zoom the page, and
  no control hides behind the notch, rounded corners, or browser toolbars.

### Session list

- **Removing a workspace** → replace "otherwise its menu shows Remove workspace
  unavailable, with the reason" with "otherwise Ox says why it cannot be
  removed".
- **Session order** → drop "indented beneath it" and "indented one level
  further"; nesting is already stated by "followed by its child sessions".
- **Pinning sessions** → replace the second sentence with: "A pinned session is
  marked as pinned and stays pinned on every page and through `oxd` restarts."
  (Bold and color are styling.)
- **Collapsing child sessions** → **Collapsing child sessions.** The user hides
  or shows every session beneath one that has children; children created while
  hidden stay hidden, hiding never closes the open session, and reloading the
  page shows them all again.
- **Menus** → **Menus.** Sessions, drafts, workspaces, and files and folders in
  the file tree each have a menu of actions; an unavailable action says why.
  (Menu button versus right-click is placement.)
- **Drafts in the sidebar** → drop "with a dotted icon" and "or "Untitled" while
  nothing is typed".

### Pull requests

- **Pull request list** → replace the first clause with "The Pull requests view
  lists the open pull requests of every account…". Groups, their rules, and the
  50 limit stay.
- **Pull request updates** → **Pull request updates.** Opening the Pull
  requests view shows the list at once, and the list stays current with GitHub
  while it shows. (The 15-second poll, and that it runs with no page open, are
  implementation choices, added by #282.)

### Sending prompts

- **Attaching images** → drop "as a thumbnail".
- **Stop** → replace the first sentence with "While the agent works, the user
  can stop the turn." Which button morphs into which, and the composer-empty and
  accepted-prompt conditions, are the page's internal state. Keep the rest.

### Transcript

- **Session header** → drop "as its tooltip"; "shows its label and the
  directory it works in".
- **Replies as Markdown** → drop "with each line break shown as a line break";
  keep the sanitizing rules.
- **Reasoning** → replace "a collapsed Thinking row" with "the reasoning,
  collapsed,"; drop "and keeps its summary where it was on screen".
- **Tool calls** → drop "Expanding or collapsing a tool call keeps its summary
  where it was on screen."
- **Working** → "…the transcript shows that the agent is working, until its
  next output appears." (The literal "Working…" is copy.)

### Approvals

- **Questions from Claude** → drop "beneath it" and the button names: "Each
  option shows its preview. The user moves back and forth between questions
  without losing answers, …".

### Sessions working together

- **Sessions can message other sessions** → replace the field list with "with
  what identifies each and its status". The list is the `list_sessions`
  protocol, owned by `docs/protocol.md`.
- **Session reports** → drop "each headed with its sender's label and rendered
  as Markdown"; replace "only the first 400 characters of a longer reply" with
  "only the start of a long reply".

### Persistence and parking

- **Database failures** → "A failure to save a workspace change is shown where
  the user made it; any other failure to save goes to `oxd`'s log. …"

### Archiving and deleting

- **Archived sessions** → replace "with an Unarchive button in place of the
  composer and settings" with "and can be unarchived from it".

### Pages and connection

- **Lost connection** → replace "it shows a Reload button" with "it offers to
  reload".

### Files

- **File tree** → drop "folders first"; replace the coloring sentences with
  "Each changed file, and each folder above one, shows how it changed, and a
  changed file shows its lines added and removed. Deleted files and folders
  show where they were."
- **File tree updates**, **File viewer updates**, **Changes updates** → replace
  "within about a second" with "as they happen".
- **File viewer** → drop "anywhere on its row but its counts" and "and marks its
  row".
- **Syntax highlighting** → drop "in colors that follow the page's light or dark
  theme".
- **Line numbers** → drop "in a gutter that stays in view as the text scrolls
  sideways"; keep that copying excludes the numbers.
- **Word wrap** → drop "A button in the tab strip"; "The user can wrap long
  lines in a file's source and the Changes view. The choice holds for every
  file until the page reloads."
- **File view modes** → drop "from buttons in its tab strip".
- **Changes view** → **Changes view.** The Changes view shows every file's diff
  against where the session's branch left the workspace's branch, counting
  commits, uncommitted edits, and untracked files but not ignored files, with
  the branch or commit and the total lines added and removed. The file tree and
  the session's composer show the same totals and open the view; opening it
  from a changed file goes to that file. Outside a Git repository there is no
  Changes view.
- **Change diffs** → "Each file in the Changes view shows its changed lines in
  context, numbered and highlighted as the file viewer highlights them, with a
  way to open the file unless it was deleted, and can be collapsed. A binary
  file, …"

### Claude Code

- **Failed startup** → replace "ends within a minute" with "does not hang".
- **Subscription usage** → **Subscription usage.** A Claude session shows each
  subscription usage limit Claude reports, how much is used and when it resets,
  from its latest turn, through parking and restarts, and shows when a reading
  is out of date because its limit has reset. (Placement, order, dimming, and
  width-dependent text are styling.)

### Ur

- **Ur's shell commands** → replace "at its timeout of two minutes or up to ten
  that Ur sets" with "at a timeout"; replace "or the start and end of output too
  long to keep whole" with "trimmed when too long".

## Borderline, kept

- **New-session choices**: finding a model by typing is a feature the user
  would miss.
- **Enter to send**: key behavior users report directly.
- **Messages sent**: "rather than as a tool call" is the feature #283 added.
- **Copying paths and IDs**: the Tailscale clause states an outcome the user
  checks from their phone.
- **Deleting a session**: long, but each clause protects the user's work.
