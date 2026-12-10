---
covers: >-
  Reference for the web client: its desktop and phone layouts, keyboard keys,
  sidebar marks, the transcript's rows, the status line below the message box,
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

On the desktop, the window holds the sidebar, the session, and, when open, a
[file](files.md#preview-a-file) and the [file pane](files.md):

- The sidebar's top row holds **Hide Sidebar**, the **Active**, **Workspaces**,
  and **Archived** sections, and **New Session**. Its bottom row holds **Add
  Workspace** and **Settings**.
- The session's top row holds its title. With the sidebar hidden, **Show
  Sidebar** leads it. An open file's top row holds its name, its folder, and
  **Close File**. **Files** sits at the window's top right.
- Drag the edge between any two columns to resize them.

Right-click a sidebar row, a workspace's name, or a session's send button to
open its menu.

### On a phone

On a phone, Ox shows one level at a time: the session list, a session, its
files, and a file or image. Choosing a session, **Files**, or a file opens the
next level, and **Back**, at the top left, returns to the one before. The
session list's top row holds the sections and **New Session**, and its bottom
row **Add Workspace** and **Settings**.

Touch and hold a sidebar row, a workspace's name, or a session's send button to
open the same menu right-clicking opens. The message box's **Return** starts a
new line, and the status line leaves out the usage windows.

With a draft in a working session, **Send** guides the current work, **Queue**
adds a later turn, and **Stop and send** replaces the current work. On the
phone, Queue and Stop and send share a line below the text.

**Queued for later** lists the tasks Ox has not handed to the harness. Click,
tap, right-click, long-press, or keyboard-activate a row to open **Edit** and
**Remove**. A dimmed transcript message has been accepted but not taken. It
cannot be edited.

## Keys

Each key works where the focus is.

| Where                          | Key                          | Does                                                       |
| ------------------------------ | ---------------------------- | ---------------------------------------------------------- |
| Message box, desktop           | **Return**                   | Sends the message.                                         |
| Message box, desktop           | **Shift+Return**             | Starts a new line.                                         |
| Message box, phone             | **Return**                   | Starts a new line. **Send** sends.                         |
| Message box, desktop           | **Option/Alt+Return**        | Queues a separate task while the agent works.              |
| Follow-up editor, desktop      | **Return**, **Shift+Return** | Saves, or starts a new line with Shift.                    |
| Follow-up editor, phone        | **Return**                   | Starts a new line. **Save** applies the edit.              |
| Follow-up editor               | **Escape**                   | Cancels the edit without stopping the turn.                |
| Elsewhere in a session         | **Escape**                   | Closes the command menu; otherwise stops the running turn. |
| Command menu                   | **Up**, **Down**             | Moves the highlight.                                       |
| Command menu                   | **Return**, **Tab**          | Inserts the highlighted command.                           |
| Model picker                   | **Up**, **Down**             | Moves through the models.                                  |
| Model picker                   | **Return**                   | Chooses the highlighted model.                             |
| Effort slider                  | **Left**, **Right**          | Moves the effort, chosen when you release the key.         |
| Menus                          | **Up**, **Down**             | Moves through the items.                                   |
| Menus                          | **Home**, **End**            | Moves to the first or last item.                           |
| Menus, pickers, and dialogs    | **Escape**                   | Closes them.                                               |
| Permission request reply       | **Return**                   | Denies the call, with the typed text as the reason.        |
| Question                       | **Return**                   | Moves to the next question, or submits on the last.        |
| Column edges                   | **Left**, **Right**          | Resizes the sidebar, an open file, or the file pane.       |
| Shell output in the transcript | **Left**, **Right**          | Scrolls the output sideways.                               |

## Sidebar marks

Each session row ends in one mark, the first of these that applies:

| Mark                    | Meaning                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Orange exclamation mark | **Waiting:** a permission request or question waits for you.                                                      |
| Spinner                 | **Running:** the agent is working on a turn.                                                                      |
| Blue speech bubble      | **Unread:** a turn ended that you have not read.                                                                  |
| Clock                   | **Background Work:** the turn ended and work the agent started in the background still runs.                      |
| Age                     | The time since the session was created: `now`, then minutes, hours, days, weeks, and years, such as `7m` or `3d`. |

A draft ends in a document mark. An archived session shows only the unread mark
or its age.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/usage-active-desktop-dark.png"
  >
  <img
    src="images/usage-active-desktop-light.png"
    alt="The Active section listing a draft with a document mark, a pinned session in bold, a running session with a spinner, a waiting session with an orange exclamation mark, a session with background work and a clock, an unread session with a blue speech bubble, and sessions showing their ages"
  >
</picture>

The title of a waiting or unread session is bold with a moving shimmer; a pinned
session's title is bold. A session becomes read when you view it with Ox's
window in front. A child session is unread after a turn you prompted; a later
turn answering only its parent does not clear that mark.

## Processes

Once a session has run a shell command, **Processes** above the transcript shows
how many of its commands are running. Open it to see each command, its ID, and
its current state or exit status. **Stop** beside a running command stops only
that process group, even if the session is paused or parked. Its final status
replaces **Stop** once it ends. While disconnected you can read the last
inventory but cannot stop a command.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/processes-desktop-dark.png"
  >
  <img
    src="images/processes-desktop-light.png"
    alt="Processes open above the transcript, with Stop beside the running dev server and an exit status beside the finished tests"
  >
</picture>

## Transcript

- **Reasoning** rows, marked with a brain, show the start of the model's
  reasoning; choose one to read all of it.
- A tool call row shows the tool and what it works on. A spinner marks a running
  call, an orange icon a call waiting for your permission, and a warning
  triangle a failed one. Choose a shell call to show its command and output.
- Messages to and from other sessions show the other session's title; choose one
  to read it.
- Choose an attached or returned image to open it in the
  [file preview](files.md#preview-a-file). On the desktop, the preview opens
  beside the chat; **Close File** closes it. On a phone, **Back** closes the
  image screen.
- Local file links
  [open in the file preview](files.md#open-a-file-from-the-transcript).
- A link to a heading in the same message scrolls to that heading.
- A waiting message shows dimmed. When the agent takes it, it appears as an
  ordinary transcript entry; this does not mean the agent followed it.
- A **Shell process** row is a completion from Ox, with the command, status, and
  plain-text output, not a message from you.
- While the agent works and no tool call is running or waiting for you, a
  spinner shows the time since the turn started, below any waiting messages.
- When you scroll up, **Scroll to Bottom**, a down arrow, returns to the latest
  output, and the transcript follows new output again.

## Status line

Below the message box, from left to right:

- **Model button:** the harness's icon, the model, and the effort. A spinner
  replaces its chevron while a model or effort change waits for the turn to end.
- **Permission mode button:** the mode's icon;
  [Change a session's mode](permissions.md#change-a-sessions-mode) shows each.
- **Usage windows**, on the desktop: each subscription window the harness
  reports, such as `5h 28% 2h 22m`, gives the window's length, the share used,
  and the time until it resets, or `reset` once it has. The share's color
  compares it with the share of the window that has passed: blue when it is 25
  points or more behind, cyan when 10 or more behind, orange when 10 or more
  ahead, and red when 25 or more ahead.

Usage windows appear once the harness reports them. They are hidden while the
session is archived.

When the chat is too narrow for the whole line, it drops the time until each
window resets first, then the effort, and then shortens the model's name.

## Context ring

A ring around the send and stop button fills as the session's context window
fills. Hover over the button to read the percentage used and the window's size
in tokens. The ring appears once the harness reports context usage, and is
hidden while the session is archived.

## Connection notices

When the page has been cut off from `oxd` for two seconds, **Connecting…**
floats under the header until Ox reconnects on its own.

**Can’t Connect to oxd**, with **Reload**, fills the window when Ox cannot reach
`oxd` at all. [Troubleshooting](troubleshooting.md) covers the causes.

## Notifications

While Ox's page is hidden, such as in a background tab or a minimized window, Ox
posts a browser notification titled with the session's name when a session:

- finishes a turn you have not read: **Turn ended**;
- waits for your permission or answer: **Waiting for approval**.

Choosing a notification brings Ox forward and opens the session. A notification
closes on its own once you read the session or answer its request. Ox asks for
permission to notify at your first click or key press. Browsers allow
notifications only on a page served over HTTPS or from `localhost`.
