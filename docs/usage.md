---
covers: >-
  How to add workspaces, start sessions from drafts, choose a model and effort,
  attach images, run slash commands and skills, steer, queue, stop, and resume work,
  organize the sidebar, and use the session and workspace menus.
does_not_belong:
  - >-
    Permission modes and answering approvals and questions, which
    docs/permissions.md covers.
  - >-
    The file pane and file previews, which docs/files.md covers.
  - >-
    Lists of shortcuts, sidebar marks, status figures, and notifications, which
    docs/interface.md covers.
  - >-
    Child sessions, worktrees, and the bundled skills, which docs/teamwork.md
    covers.
  - >-
    How harnesses differ, which docs/harness-support.md covers.
  - >-
    Configuration fields, which docs/configuration.md covers, and file
    locations, which docs/storage.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Manage sessions

A session is one agent's conversation in one working directory. For a guided
first session, follow [Your first session](getting-started.md); for how
workspaces, sessions, and working copies relate, see
[Sessions, context, and working copies](introduction.md).

## Add a workspace

A workspace is a project folder on the Mac that runs Ox. The sidebar lists each
workspace's sessions under its name.

1. Choose **Add Workspace**, the folder with a plus at the top of the sidebar.
2. In **Absolute path on Mac**, enter the folder's full path, starting with `/`.
3. Choose **Add**.

The sidebar lists the new workspace, switching out of **Archived** if needed.
Adding a folder that is already a workspace keeps the existing one.

To remove a workspace, right-click its name or long-press it, choose **Remove
Workspace…**, then **Remove**. The item is available once the workspace has no
sessions, archived ones included. The folder stays on disk.

To rename a workspace, right-click or long-press its name and choose
**Rename…**. The current name is selected. Type a name of up to 48 characters
and choose **Rename**. The sidebar and draft workspace picker use the new name;
renaming does not move or rename the folder. Leave the name empty to show the
folder name again.

## Start a session

1. Choose **New Session**, the pencil at the end of a workspace's name, or
   right-click the name and choose **New Session**. A draft opens in that
   workspace.

2. Above the message box, check **Workspace**. Choose it to pick another
   workspace, or **Add Workspace…** to add one for this draft. If workspaces
   share a name, the picker shows their full paths.
3. In a Git repository with at least one commit, choose where the session works
   from the **Worktree** menu above the message box: **New Worktree**, the
   default, or **Work Locally**.
   [Run a session in a worktree](teamwork.md#run-a-session-in-a-worktree)
   explains the two.
4. Below the message box, use the model button to
   [choose a model and effort](#choose-a-model-and-effort) and the icon beside
   it to [set the permission mode](permissions.md#change-a-sessions-mode).
5. Type the first prompt, attach images, or both, and choose **Send**. A spinner
   replaces **Send** and the box stays locked until the session opens.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/new-session-phone-dark.png"
  >
  <source
    media="(max-width: 700px)"
    srcset="images/new-session-phone-light.png"
  >
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/new-session-desktop-dark.png"
  >
  <img
    src="images/new-session-desktop-light.png"
    alt="A new-session draft in the atlas workspace, with the Workspace and Worktree menus above an empty message box and Opus 5.5 High below it"
  >
</picture>

The session appears in its workspace and starts working. Ox also sends the first
4,000 characters of your first text prompt to the
[titling model](configuration.md#fields), which can be different from the
session's model. To keep a title of your own,
[rename the session](#session-menu) after the generated title appears; it can
replace a rename made while you wait.

### Drafts

A draft with text or images stays at the top of its workspace with a document
mark when you switch sessions. The sidebar shows its first nonblank line,
shortened to 48 characters, or **New Session** for images alone. That label
stays after **Send** until the session gets a title or its first text prompt.

A draft left blank is dropped when you leave it. To remove a draft, right-click
or long-press it and choose **Discard Draft**.

Tabs at the same Ox address in one browser share
[saved drafts](storage.md#browser-storage). Each tab saves the drafts you edit
in it, including their images. Another tab shows those changes after reloading;
the last edit to the same draft is kept. The local and Tailscale addresses have
separate drafts, even on one Mac. If **Drafts could not be saved on this
device** appears, copy your text and keep the original images before reloading.

## Choose a model and effort

Choose the model button below the message box. On a phone, the picker opens with
the keyboard hidden; tap the search field to raise it.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/usage-model-phone-dark.png"
  >
  <source
    media="(max-width: 700px)"
    srcset="images/usage-model-phone-light.png"
  >
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/usage-model-desktop-dark.png"
  >
  <img
    src="images/usage-model-desktop-light.png"
    alt="The model picker for a new session, with search, models grouped by harness, Opus 5.5 checked, and High selected in the effort choices"
  >
</picture>

- Use **Search models** to filter by model or harness name, then choose a match.
- Move the **Effort** slider at the foot of the picker. The setting changes when
  you release the thumb or arrow key. The slider appears only when the model
  offers more than one effort.

In a draft, the picker lists every configured harness's models, so choosing a
model also chooses the harness. When you choose a model or reopen a saved draft,
Ox keeps the effort if the model offers it. Otherwise it shows and uses the
model's first effort, or none for a model without effort levels. A session keeps
its harness: its picker lists only that harness's models.

You can change a session's model or effort even while it is working. A change
made during a turn waits until the turn ends, and a spinner beside the model
marks the pending change. Anything you send meanwhile waits for the change. If
the harness refuses it, Ox releases the message on the settings that took
effect. The models come from [`config.json`](configuration.md).

## Attach images

A prompt takes PNG, JPEG, GIF, and WebP images, up to 10 MiB in total, with or
without text.

- Choose **Attach Images**, the **+** button in the message box, and select
  files.
- Paste an image into the message box or drop files onto the box.

Attached images appear in a card above the message box. Choose a thumbnail to
view it full size or its **×** to remove it. Ox checks each file in order: one
that cannot attach gets a tile with its name and reason, and files that fit
still attach. Dismiss a rejection with its **×** or leave it; only accepted
images are sent. After sending, you can open the image from the
[transcript](interface.md#transcript).

## Run slash commands and skills

Type `/` at the start of the message to open the list of commands and skills.
Type part of a name to filter it; the match can be anywhere in the name:

- **`/clear`** starts the model's context fresh. It takes no arguments.
- **`/compact`** compacts the conversation, with any text after it as
  instructions for the summary, in the
  [harnesses that support it](harness-support.md#in-a-session).
- Installed skills appear with their argument hints and descriptions.

Choose a name, type any arguments after it, and send the message. Send `/clear`
and `/compact` without images. See [Keys](interface.md#keys) for keyboard
selection.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/skills-phone-dark.png"
  >
  <source media="(max-width: 700px)" srcset="images/skills-phone-light.png">
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/skills-desktop-dark.png"
  >
  <img
    src="images/skills-desktop-light.png"
    alt="The list above the draft groups /clear and /compact under Commands and installed skills under Skills, with argument hints and descriptions"
  >
</picture>

Ox reads the [skills folder](storage.md#ox-files) each time the menu opens, so a
skill you add or edit appears without restarting Ox. A prompt that starts with
`/` and names no command or installed skill is refused. To ask about an absolute
path, start with words, for example `Explain /Users/sam/harbor/main.go`. The
skills Ox installs are described in
[Use the bundled skills](teamwork.md#use-the-bundled-skills).

## Steer or stop a turn

While the agent is working and the session is not paused, type a message or
attach an image to reveal **Steer**. To open the send menu on desktop, click the
arrow beside **Steer** or right-click **Steer**. On a phone, touch and hold
**Steer**.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/follow-ups-phone-dark.png"
  >
  <source media="(max-width: 700px)" srcset="images/follow-ups-phone-light.png">
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/follow-ups-desktop-dark.png"
  >
  <img
    src="images/follow-ups-desktop-light.png"
    alt="Two numbered follow-ups above a working draft, with the working-turn controls beside the text"
  >
</picture>

- **Guide the current work.** Choose **Steer** (or **Steer now** in the send
  menu) or press **Return** on desktop. The message waits for the agent's next
  opportunity to take input: a tool call or approval can hold it up, and if the
  turn ends first, it can start the next turn. You can steer again while
  messages are waiting. The next eligible model step takes your steer together
  with waiting messages, child reports, and shell completions, in arrival order.
  Each stays dimmed above the working timer until taken, then appears as an
  ordinary transcript entry.
- **Save a separate task for later.** Choose **Queue for after this turn** from
  the send menu. Each task gets its own turn, oldest first. Above three rows,
  choose the queued-message count to expand the list. Choose a row's pencil on
  desktop or tap its text on a phone to edit the message in the composer.
  **Save** updates the queued text and images; **Cancel** discards the edit.
  Either brings back your previous draft. The row's **×** removes it. Once Ox
  hands the task to the harness, it leaves the queue.
- **Replace the current work.** Type the new instruction or attach images and
  choose **Stop and send** from the send menu. Ox accepts the replacement before
  stopping the current turn. It drops untaken messages and queued tasks, not
  completed work. The replacement stays dimmed until the agent takes it. To
  discard it before handoff, choose **Stop**. See
  [What keeps running](lifecycle.md#quit) if you leave Ox.
- **Stop the turn.** Press **Escape**, or choose **Stop**, the square button in
  the box while the agent works, even if it holds a draft. Stop pauses this
  session, clears its follow-ups, drops messages the agent has not taken, and
  stops commands the interrupted turn launched. A command from an earlier turn
  keeps running; if the agent has not yet taken its result, the result waits for
  you to resume. To stop just one command without interrupting the turn, use
  [Processes](interface.md#processes). The turn's output stays in the
  transcript, and its changes stay on disk in [Files](files.md).
- **Give a new instruction after Stop.** Type it in the message box and send it.
  Sending resumes the session with your instruction ahead of waiting child
  reports and shell completions. To resume without sending anything, choose
  **Resume** in the sidebar's [session menu](#session-menu). A waiting report or
  shell completion can then start a turn. Neither action replays the stopped
  turn.

## Organize the sidebar

The sidebar opens on its workspaces, listed alphabetically. Within a workspace,
drafts come first, newest first, then pinned sessions, then other sessions. A
new top-level session starts at the top of the unpinned sessions, whether you or
another session started it. When an agent takes a message directly from you, its
session moves to the top of its tier. Queued messages and messages from other
sessions do not change the order.

Children of the same parent are ordered by creation time, newest first.
Messaging a child moves neither it nor its parent.

**Show Archived**, the archive box at the top of the sidebar, switches the list
to archived top-level sessions by workspace, pinned first, then newest first
within each tier. Choose it again to return to the workspaces.

Choose a workspace's name to hide or show all of its rows in that list.
[Delegate to child sessions](teamwork.md#delegate-to-child-sessions) covers
showing and hiding a session's children, and
[Sidebar marks](interface.md#sidebar-marks) explains each row's mark.

## Session menu

Right-click or long-press a session in the sidebar for its menu. The ellipsis
**Session Actions** menu in the open session's header offers **Rename…**,
**Archive** (or **Unarchive**), and **Delete…** where applicable; **Pin**,
**Unpin**, and **Resume** are in the sidebar menu only:

| Item          | Does                                                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Pin**       | Keeps a top-level session bold and above unpinned sessions in its workspace. **Unpin** reverses it.                                       |
| **Rename…**   | Sets a top-level session's title, up to 48 characters. The current title is selected when the dialog opens.                               |
| **Resume**    | Resumes a paused session without sending a prompt.                                                                                        |
| **Archive**   | Stops and archives the session and its descendants. None can be running a turn, waiting on you, or have a model or effort change pending. |
| **Unarchive** | Returns an archived session and every session beneath it. A child's item is available once its parent is unarchived.                      |
| **Delete…**   | After you confirm, deletes the session, every session beneath it, and their transcripts from Ox. This cannot be undone.                   |

To find an archived session, look under its top-level session. **Show Archived**
lists families whose top-level session is archived. If only a child was
archived, expand its family in the regular workspace list and choose
**Unarchive** from the child's menu.

Archiving or deleting the open session closes it on the desktop and returns to
the session list on a phone. An archived session's transcript stays readable. If
archiving stops its harness during a background task, the transcript records a
stop notice. An **Archived** bar with **Unarchive** takes the place of its box
and strip.
[Run a session in a worktree](teamwork.md#run-a-session-in-a-worktree) covers
archiving and deleting a session that owns a worktree, and
[Session cleanup](storage.md#session-cleanup) lists what each action leaves on
disk.
