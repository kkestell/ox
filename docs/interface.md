---
covers: >-
  Reference for the web client: its desktop and phone layouts, keyboard keys,
  sidebar marks, the transcript's rows, the session strip below the message box,
  connection notices, and notifications.
does_not_belong:
  - >-
    Step-by-step tasks, which docs/usage.md, docs/permissions.md, and
    docs/files.md cover.
  - >-
    Which harness reports which figures, which docs/harness-support.md covers.
  - >-
    Fixing connection errors, which docs/troubleshooting.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Interface reference

Look up controls, keys, marks, and figures here. For tasks, see
[Manage sessions](usage.md), [Permissions](permissions.md), and
[Inspect files and changes](files.md).

## Layout

On the desktop, the window holds the sidebar, the session's tabs and, when open,
the inspector:

- The sidebar's top row holds **Hide Sidebar**, then **Add Workspace**, **Show
  Archived**, and **Settings**. **Show Archived** switches the list between
  workspaces and archived sessions. Each workspace's name ends in its **New
  Session** pencil.
- The header spans the session and inspector. It holds the title and the
  ellipsis **Session Actions** menu, with **Show Sidebar** on the left when the
  sidebar is hidden. **Processes** and **Files** on the right switch the
  inspector between [processes](#processes) and the [file tree](files.md). Each
  session starts with the file tree open.
- **Chat**, files and transcript images are [tabs](files.md#arrange-tabs) you
  can stack or split into panes. The tab strip appears when you open a file or
  image. An italic tab is a preview.
- Drag the edge between columns or panes to resize them.

Header icons are muted by default. The icon stands out when its panel, list, or
menu is open.

Below the transcript, numbered follow-ups appear in the order they will run.
Attached images and command choices appear in cards tucked behind the message
box. The box holds the text between the attachment and send controls. The square
stops a running turn. Adding text or an image reveals **Steer** and its send
menu during an unpaused turn; **Send** submits an idle draft. A
[request card](permissions.md#answer-a-permission-request) takes the box's place
while the agent waits for an answer. The [session strip](#session-strip) sits
below either one.

Right-click a sidebar row, a workspace's name, or **Steer** to open its menu.

### On a phone

On a phone, Ox shows one level at a time: the session list, a session, its
files, a file or image, and processes. The session's header holds its title,
**Back**, the ellipsis **Session Actions** menu, and buttons for **Processes**
and **Files**. Choosing a session, **Files**, a file, or **Processes** opens the
next level; **Back** returns to the one before. The session list's top row holds
**Add Workspace**, **Show Archived**, and **Settings**.

The session moves with the on-screen keyboard in Safari and in the Home Screen
app; its header can slide out of view while typing.

Return adds a line. Tap **Send** or **Steer** to submit the draft, or touch and
hold **Steer** for the send menu. Submitting a draft dismisses the keyboard.
Touch and hold a sidebar row or workspace name for its menu. Tap a queued
message to edit it in the box; **Save** or **Cancel** brings back the draft you
were writing. The strip's controls open as sheets, including the meter with its
context and usage details. See
[Steer or stop a turn](usage.md#steer-or-stop-a-turn) for working with queued
and replacement messages.

## Keys

Each key works where the focus is. Control also works in place of Command for
the desktop send shortcuts.

| Where                                             | Key                          | Does                                                                                                   |
| ------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| Message box, desktop                              | **Return**                   | Sends now, steering a running turn.                                                                    |
| Message box, desktop                              | **Command+Return**           | Sends now, steering a running turn.                                                                    |
| Message box, desktop                              | **Command+Shift+Return**     | Stops a running, unpaused turn and sends its replacement.                                              |
| Message box, desktop                              | **Shift+Return**             | Starts a new line.                                                                                     |
| Message box, phone                                | **Return**                   | Starts a new line.                                                                                     |
| Empty message box                                 | **Up**                       | Edits the last queued message when the command list is closed.                                         |
| Follow-up editor, desktop                         | **Return**, **Shift+Return** | Saves, or starts a new line with Shift.                                                                |
| Follow-up editor, phone                           | **Return**                   | Starts a new line. **Save** applies the edit.                                                          |
| Follow-up editor                                  | **Escape**                   | Cancels the edit without stopping the turn.                                                            |
| Session                                           | **Escape**                   | Closes an open menu or picker first, otherwise cancels a queued edit, otherwise stops the turn.        |
| Command menu                                      | **Up**, **Down**             | Moves the highlight.                                                                                   |
| Command menu                                      | **Return**, **Tab**          | Inserts the highlighted command.                                                                       |
| Model picker                                      | **Up**, **Down**             | Moves through the models.                                                                              |
| Model picker                                      | **Return**                   | Chooses the highlighted model.                                                                         |
| Effort choices                                    | **Left**, **Right**          | Chooses the adjacent effort level.                                                                     |
| Menus                                             | **Up**, **Down**             | Moves through the items.                                                                               |
| Menus                                             | **Home**, **End**            | Moves to the first or last item.                                                                       |
| Menus                                             | A letter                     | Moves to the next item beginning with that letter.                                                     |
| Menus, pickers, and dialogs                       | **Escape**                   | Closes them.                                                                                           |
| Permission card, reply empty and focus outside it | **1**, **2**                 | Allows or denies the call.                                                                             |
| Permission request reply                          | **Return**                   | Denies the call, with the typed text as the reason.                                                    |
| Question, outside the text field                  | **1–9**                      | Picks the numbered choice or focuses Other. A single choice advances unless this is the last question. |
| Question                                          | **Return**                   | Moves to the next question, or submits on the last.                                                    |
| Tab strip                                         | **Left**, **Right**          | Selects the adjacent tab in the pane.                                                                  |
| Column edges and vertical split dividers          | **Left**, **Right**          | Resizes the sidebar, inspector or adjacent panes.                                                      |
| Horizontal split dividers                         | **Up**, **Down**             | Resizes the panes above and below the divider.                                                         |
| Tool output in the transcript                     | **Left**, **Right**          | Scrolls the output sideways.                                                                           |

## Sidebar marks

Each session row begins with a status dot, the first of these that applies:

| Dot               | Meaning                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------- |
| Orange dot        | **Waiting:** a permission request or question waits for you.                                 |
| Green dot         | **Running:** the agent is working on a turn.                                                 |
| Blue dot          | **Unread:** a turn ended that you have not read.                                             |
| Hollow green ring | **Background Work:** the turn ended and work the agent started in the background still runs. |
| Gray dot          | **Idle:** none of the above.                                                                 |
| Hollow gray ring  | **Archived:** the session is archived and has no unread turn.                                |

A draft begins with a document mark instead. Guide lines run from a parent's dot
to its child sessions' dots.

A green terminal icon at the end of a row means that session's
[Processes](#processes) badge has a count. The icon is independent of the status
dot. Hover over the session title to see the time since it was created: `now`,
then minutes, hours, days, weeks, and years, such as `7m` or `3d`.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/sidebar-marks-desktop-dark.png"
  >
  <img
    src="images/sidebar-marks-desktop-light.png"
    alt="The Workspaces section listing a draft with a document mark, a pinned session in bold, a running session with a green dot, a waiting session with an orange dot, a session with background work and a hollow green ring whose waiting and unread child sessions hang from it on guide lines, an unread session with a blue dot, idle sessions with gray dots, and a green terminal icon beside the latency investigation"
  >
</picture>

A running session's title shimmers. Only pinned sessions have bold titles. A
session becomes read when you view it with Ox's window in front. A child session
is unread after a turn you prompted; a later turn answering only its parent does
not clear that mark.

## Processes

Choose the **Processes** terminal icon in the header. On desktop it opens the
inspector in place of the file tree, and choosing it again closes the inspector.
On a phone it opens its own screen. The green badge counts commands that are
still running after five seconds. Short commands never show a badge, and the
badge disappears when no command qualifies. The list shows commands immediately.

The list holds the session's shell commands: running ones first, then finished
ones under a **Finished** heading, the latest to finish first, with dimmed
titles. Each row is one line: a chevron, a status icon, the command's
description, or the command itself when it has none, and how long it has run or
ran, such as `8s` or `4m 12s`. Click the line to show the whole command beneath
it; hover over the time on desktop to read when it started. With no commands,
the list shows **No Processes**.

| Icon           | Meaning                                             |
| -------------- | --------------------------------------------------- |
| Gray spinner   | **Running**                                         |
| Orange spinner | **Stopping**                                        |
| Green check    | **Exited:** the command finished with status 0.     |
| Red cross      | **Failed:** a nonzero status, or ended by a signal. |
| Gray square    | **Stopped:** a stop was requested before it ended.  |

Right-click or touch and hold a running command and choose **Stop** to stop only
that process group, even if the session is paused or parked. While disconnected
you can read the last inventory but cannot stop a command.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/processes-desktop-dark.png"
  >
  <img
    src="images/processes-desktop-light.png"
    alt="Processes open in the desktop inspector, with a green badge showing 2 running commands on the terminal icon, finished commands under a Finished heading, and a chevron, status icon, description, and time on each row"
  >
</picture>

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/processes-phone-dark.png"
  >
  <img
    src="images/processes-phone-light.png"
    alt="Session on a phone with Processes and Files in the header, and a green badge showing 2 running commands"
  >
</picture>

## Transcript

- **Reasoning** rows, marked with a brain, show the start of the model's
  reasoning on a single line. Choose the chevron or brain on an expandable row
  to read all of it or collapse it again. When a Pi GPT reasoning block is a
  single bold label such as `**Searching files**`, the transcript shows it as
  plain text.
- A tool call row shows the tool and what it works on. Paths inside the
  session's folder appear relative to it, and narrow rows shorten the folder
  part before the file name. Search rows show the pattern. A spinner marks a
  running call, an orange icon a call waiting for your permission, and a warning
  triangle a failed one. Choose an expandable tool call to see its returned
  text, if any. A shell call also shows its command; one that returns while the
  command is still running shows **Background**, and one that finishes shows its
  exit or signal status.
- Messages to and from child sessions show the other session's name; messages
  from top-level sessions show their title. Choose an expandable message to read
  all of it, including any returned tool output.
- Choose an attached or returned image to open an **Image**
  [preview tab](files.md#preview-a-file) on the desktop. On a phone, **Back**
  closes the image screen.
- Plain web URLs in messages are clickable links. Local file links and absolute
  file paths
  [open in the file preview](files.md#open-a-file-from-the-transcript).
- A link to a heading in the same message scrolls to that heading.
- A waiting message shows dimmed. When the agent takes it, it appears as an
  ordinary transcript entry; this does not mean the agent followed it.
- A **Shell completed** row records the end of a background command, with its
  exit or signal status. Choose it to show the command and plain-text output. It
  is a notification from Ox, not a message from you.
- While the agent works and no tool call is running or waiting for you, a
  spinner shows the time since the turn started, below any waiting messages.
- When you scroll up, **Scroll to Bottom**, a down arrow, returns to the latest
  output, and the transcript follows new output again.

## Session strip

The strip starts with the [model picker](usage.md#choose-a-model-and-effort),
which shows the selected model and effort, and the
[permission mode icon](permissions.md#change-a-sessions-mode). At the right is
the meter when the harness reports context or usage. On the phone, the strip
keeps to one line: a model name too long to fit ends in an ellipsis, and the
effort stays in full. An archived session shows an **Unarchive** bar instead of
the box and strip.

### Context and usage meter

The strip shows how much of the context window is full as a percentage and
highlights it at 85% or more. If the harness reports only subscription usage,
the meter shows a gauge instead.

On the desktop, the strip also shows a bar for each subscription usage window,
with the window's length, the share used, and the time until it resets, or the
day and time when the reset is at least a day away. Windows that do not fit
beside the strip's controls are hidden; the meter lists them all. On the phone,
a reading such as **5h 94%** beside the meter marks a window that needs
attention. A window at 90% or more, or at least 25 percentage points ahead of
even pace, shows in the warning color.

Choose the meter to see token counts, usage windows, reset times, and the age of
the latest usage reading. Each bar's fill shows the share used; its tick shows
the share of the window's time already elapsed. Fill beyond the tick means usage
is ahead of pace. A window past its reset time reads **reset** until a fresh
reading arrives.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/context-and-usage-phone-dark.png"
  >
  <source
    media="(max-width: 700px)"
    srcset="images/context-and-usage-phone-light.png"
  >
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/context-and-usage-desktop-dark.png"
  >
  <img
    src="images/context-and-usage-desktop-light.png"
    alt="Context at 92%, a nearly full five-hour usage window ahead of its pace tick, and a weekly window behind pace"
  >
</picture>

## Connection notices

**Connecting…** appears under the header when an established connection is lost
for two seconds; the page retries. **Can’t Connect to oxd**, with **Reload**,
means the page’s first connection failed. See
[Troubleshooting](troubleshooting.md).

## Notifications

While Ox's page is hidden, such as in a background tab or a minimized window, Ox
posts a browser notification titled with the session's name when a session:

- finishes a turn you have not read: **Turn ended**;
- waits for your permission or answer: **Waiting for approval**.

Choosing a notification brings Ox forward and opens the session. A notification
closes on its own once you read the session or answer its request. Ox asks for
permission to notify at your first click or key press. Browsers allow
notifications only on a page served over HTTPS or from `localhost`.
