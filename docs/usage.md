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

1. Choose **Add Workspace**, the button at the bottom left of the sidebar.
2. In **Absolute path on Mac**, enter the folder's full path, starting with `/`.
3. Choose **Add**.

The sidebar turns to **Workspaces** and lists the new workspace. Adding a folder
that is already a workspace keeps the existing one.

To remove a workspace, right-click its name or long-press it, choose **Remove
Workspace…**, then **Remove**. The item is available once the workspace has no
sessions, archived ones included. The folder stays on disk.

## Start a session

1. Choose **New Session**, the pencil button at the top of the sidebar, or
   right-click a workspace's name and choose **New Session**.

   A draft opens in the workspace you were working in: the selected session's or
   draft's, or else the first workspace alphabetically.

2. Above the message box, check **Workspace**. Choose it to pick another
   workspace, or **Add Workspace…** to add one for this draft.
3. In a Git repository with at least one commit, choose where the session works
   from the menu below it: **New Worktree**, the default, or **Work Locally**.
   [Run a session in a worktree](teamwork.md#run-a-session-in-a-worktree)
   explains the two.
4. Below the message box, choose the model, effort, and permission mode; see
   [Choose a model and effort](#choose-a-model-and-effort) and
   [Permissions](permissions.md).
5. Type the first prompt, attach images, or both, and press **Return** or choose
   **Send**.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/new-session-desktop-dark.png"
  >
  <img
    src="images/new-session-desktop-light.png"
    alt="A new-session draft in the atlas workspace, with the Workspace and Worktree menus above an empty message box and Opus 5.5 High below it"
  >
</picture>

The session appears in its workspace and starts working. Ox titles it from the
first prompt; rename it from its menu.

### Drafts

A draft with text or images is listed at the top of its workspace with a
document mark and its first line as its title, and stays when you switch to
another session. A draft left blank is dropped when you leave it. To remove a
draft, right-click or long-press it and choose **Discard Draft**.

Drafts, and text typed into a session's message box but not sent, are saved in
the browser, so they survive a reload but stay on the device where you typed
them.

## Choose a model and effort

The model button below the message box shows the harness's icon, the model, and
its effort. Choose it to open the model picker.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/usage-model-desktop-dark.png"
  >
  <img
    src="images/usage-model-desktop-light.png"
    alt="The model picker open over a new-session draft: a Search models field, Claude Code, Pi, and Ur models with Opus 5.5 checked, and an Effort slider from Low to Max set to High"
  >
</picture>

- **Search models** filters the list by model or harness name. **Up** and
  **Down** move through the matches and **Return** chooses one.
- **Effort** is a slider over the efforts the model offers. It appears when the
  model offers more than one.

In a draft, the picker lists every configured harness's models, so choosing a
model also chooses the harness. Choosing a model keeps the effort when the new
model offers it, and otherwise takes the model's first effort. A session keeps
its harness: its picker lists only that harness's models.

You can change a session's model or effort even while it is working. A change
made during a turn waits until the turn ends, and a spinner replaces the chevron
on the model button until it applies. Anything you send meanwhile waits for the
change. If the harness refuses it, Ox releases the message on the settings that
took effect. The models come from [`config.json`](configuration.md).

## Attach images

A prompt takes PNG, JPEG, GIF, and WebP images, up to 10 MiB in total, with or
without text.

- Choose **Attach Images**, the **+** button in the message box, and select
  files.
- Paste an image into the message box.

Attached images appear above the text. Choose **Remove Image** on a thumbnail to
take it off. After sending, you can open the image from the
[transcript](interface.md#transcript).

## Run slash commands and skills

Type `/` at the start of an empty message box. A menu above the message box
lists the commands whose names start with what follows the slash:

- **`/clear`** starts the model's context fresh. It takes no arguments.
- **`/compact`** compacts the conversation on
  [supported harnesses](harness-support.md#in-a-session), with any text after it
  as instructions for the summary.
- On Claude Code and Pi, each skill installed in
  [Ox's skills folder](storage.md#ox-files), with its argument hint and
  description.

**Up** and **Down** move the highlight, **Return** or **Tab** inserts the
highlighted command, and **Escape** closes the menu. Type the arguments after
the command and send it.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/skills-desktop-dark.png"
  >
  <img
    src="images/skills-desktop-light.png"
    alt="The command menu above the message box after typing a slash, listing /clear, /compact, and skills such as /ox-plan and /ox-review with their argument hints and descriptions"
  >
</picture>

Ox reads the skills folder each time the menu opens, so a skill you add or edit
appears without restarting Ox. A prompt that starts with `/` and names no
command or installed skill is refused. The skills Ox installs are described in
[Use the bundled skills](teamwork.md#use-the-bundled-skills).

## Steer or stop a turn

- **Send a message while the agent works.** You don't need to stop the turn. The
  message waits for the agent's next opportunity to take input: a tool call or
  approval can hold it up, and if the turn ends first, it can start the next
  turn. It shows dimmed above the working timer until taken, then appears as an
  ordinary transcript entry. Ox refuses another send while an input is waiting.
- **Save a separate task for later.** While the agent works, choose **Queue**
  instead of **Send**. Each task gets its own later turn, oldest first. Choose a
  row in **Queued for later** to edit its text or images, or remove it. It
  remains editable until Ox hands it to the harness, even while a permission
  request or question waits. Sending a correction skips ahead of these tasks.
  Closing the page leaves them queued on your Mac; quitting Ox does not.
- **Replace the current work.** Type the new instruction or attach images and
  choose **Stop and send**. Ox accepts the replacement before stopping the
  current turn. It drops untaken messages and queued tasks, not completed work.
  The replacement stays dimmed until the agent takes it. Closing the page does
  not cancel it. To discard it before handoff, choose **Stop** instead.
- **Stop the turn.** Press **Escape**, or choose **Stop**, the square button in
  an empty message box while the agent works. Right-clicking or long-pressing
  the send button also offers **Stop** when you have text in the box. Stop
  pauses this session, clears its follow-ups, drops messages the agent has not
  taken, and stops commands the interrupted turn launched. A command from an
  earlier turn keeps running; if the agent has not yet taken its result, the
  result waits for you to resume. To stop just one command without interrupting
  the turn, use [Processes](interface.md#processes). The turn's output stays in
  the transcript, and its changes stay on disk in [Files](files.md).
- **Give a new instruction after Stop.** Type it in the message box and send it.
  Sending resumes the session with your instruction ahead of waiting child
  reports and shell completions. To resume without sending anything, choose
  **Resume** in the [session menu](#session-menu). A waiting report or shell
  completion can then start a turn. Neither action replays the stopped turn.

## Organize the sidebar

The three buttons at the top of the sidebar switch its section:

- **Active** lists drafts and every session that is not parked or archived,
  along with parked sessions that are pinned or unread. The session you are
  viewing stays listed until you leave it.
- **Workspaces**, the section Ox opens on, lists every workspace alphabetically,
  each with its drafts, then pinned sessions, then the rest, newest first.
- **Archived** lists archived sessions by workspace.

Choose a workspace's name to collapse or expand it. A collapsed workspace in
**Active** still shows its running and unread sessions and the one you are
viewing. [Delegate to child sessions](teamwork.md#delegate-to-child-sessions)
covers showing and hiding a session's children, and
[Sidebar marks](interface.md#sidebar-marks) explains each row's mark.

## Session menu

Right-click or long-press a session in the sidebar for its menu:

| Item          | Does                                                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Pin**       | Keeps a top-level session bold at the top of its workspace and in **Active**. **Unpin** reverses it.                                      |
| **Rename…**   | Sets a top-level session's title, up to 48 characters.                                                                                    |
| **Resume**    | Resumes a paused session without sending a prompt.                                                                                        |
| **Archive**   | Stops the session and every session beneath it and moves them to **Archived**. Available while none of them is running or waiting on you. |
| **Unarchive** | Returns an archived session and every session beneath it. A child's item is available once its parent is unarchived.                      |
| **Delete…**   | After you confirm, deletes the session, every session beneath it, and their transcripts from Ox. This cannot be undone.                   |

An archived session's transcript stays readable, with an **Unarchive** button
over its message box.
[Run a session in a worktree](teamwork.md#run-a-session-in-a-worktree) covers
archiving and deleting a session that owns a worktree, and
[Session cleanup](storage.md#session-cleanup) lists what each action leaves on
disk.
