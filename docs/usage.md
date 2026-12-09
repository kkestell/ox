# Manage sessions

A session is one agent's conversation and working directory. For a guided first
walkthrough, follow [Your first session](getting-started.md).

## Add or remove a workspace

A workspace is a project folder listed as a group in the sidebar.

- **Add a workspace:** choose **Add Workspace** at the bottom of the sidebar,
  enter the folder's absolute path on the Mac running Ox, and choose **Add**. Ox
  switches to Workspaces and shows the new group.
- **Collapse or expand a workspace:** click or tap its name heading in the
  sidebar.
- **Remove a workspace:** right-click or long-press its heading, choose **Remove
  Workspace…**, and confirm. The command is enabled only when the workspace has
  no sessions (archived sessions included). The folder stays on disk.

## Start a session

1. Press **⌘N**, click **New Session** in the toolbar, or right-click a
   workspace heading and choose **New Session…**.
2. Above the message box, verify the **Workspace** row.
3. In a Git workspace with at least one commit, choose where the session works:
   - **New Worktree** (default) creates an isolated Git worktree on a new branch
     `ox/<session-id>` starting at the repository's current `HEAD`.
   - **Work Locally** runs the agent directly in the workspace folder, sharing
     working files and uncommitted edits.
4. Click the model selector in the composer to pick the harness, model, effort
   level, and permission mode.
5. Type a prompt (or attach an image) and press **Return** (or **⇧⌘D**).

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/new-session-dark.png"
  >
  <img
    alt="The New Session draft view showing the atlas workspace selector, New Worktree selector, and composer with Opus 5.5 High"
    src="images/new-session-light.png"
  >
</picture>

Unsent drafts that contain text or attached images appear at the top of their
workspace in the sidebar and persist across app restarts. Navigating away from a
blank draft drops it automatically. Right-click a draft row and choose **Discard
Draft** to remove a saved draft.

## Steer, queue, or stop work

- **Send a follow-up while working:** type a message and send it while the agent
  is running or waiting on an approval. Ox queues the message (shown dimmed at
  the bottom of the transcript) and delivers it to the harness at its next step.
  Only one message can be queued at a time.
- **Stop a turn:** press **Escape** (when the skill menu is closed), press
  **⌘.**, click the blue **Stop** button when the draft is empty, or long-press
  the send/stop button and choose **Stop**. Stopping ends the current turn and
  keeps all output produced so far.

Stopping is not an undo. Inspect files before asking the agent to continue or
revert edits.

## Change model, effort, or permission mode

Click the settings menu at the bottom of the composer (or open the **Session**
menu on Mac) to change a session's model, effort level, or permission mode:

- A session keeps its harness once created; the menu lists the models configured
  for that harness in [`config.json`](configuration.md).
- Model and effort changes can be made at any time, including during work. A
  spinner appears beside the selector until the harness confirms the change.
- Permission mode changes (**Manual**, **Auto**, **YOLO**) apply to the next
  tool call routed. See [Permissions and Auto mode](permissions.md).

## Attach images

You can send one or more images (PNG, JPEG, GIF, or WebP) with or without text,
up to **10 MiB** total per prompt:

- Click **+** in the composer to choose image files (or Photo Library on
  iPhone).
- Paste images directly into the composer with **⌘V**.
- Drag and drop image files onto the transcript, draft view, or composer.

Click any image in a transcript to open it full-size in Quick Look.

## Use skills

Claude Code sessions load skills from `~/.config/ox/skills/` (or
`$XDG_CONFIG_HOME/ox/skills/`). Each skill lives in its own folder with a
`SKILL.md` file.

1. Type `/` in an empty composer on a Claude Code session.
2. The skill menu rises above the composer, listing every installed skill as
   `/ox:<name>` with its argument hint and description.
3. Keep typing to filter by prefix, use **Up** / **Down** to move the highlight,
   and press **Return** or **Tab** (or click) to insert `/ox:<name> `. Press
   **Escape** to dismiss the menu.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skills-dark.png">
  <img
    alt="The liquid glass skill completion menu open above the composer, listing /ox:review, /ox:pipeline, /ox:research, /ox:sweep, and /ox:handoff"
    src="images/skills-light.png"
  >
</picture>

Ox checks the skills directory live whenever you open the menu, so adding or
editing a skill takes effect without restarting `oxd`.

## Organize the sidebar

Use the segmented picker in the sidebar toolbar to switch views:

- **Active** (bolt icon): shows workspaces with drafts, pinned sessions, or
  families containing a non-archived, non-parked session.
- **Workspaces** (folder icon, default): shows every workspace alphabetically
  with its drafts, pinned sessions, and unpinned sessions.
- **Archived** (archive icon): shows archived sessions grouped by workspace.

Right-click a session on the desktop or long-press it on iPhone to:

- **Pin / Unpin:** keeps a top-level session bold at the top of its workspace
  and visible in **Active** even when parked.
- **Rename…:** sets a custom one-line title (1–48 characters) on a top-level
  session.
- **Archive:** moves an idle, background, or parked session (and its children)
  to **Archived** and removes its managed worktree while keeping its Git branch.
  Archive is disabled if any member of the family is running or waiting. See
  [worktree cleanup checks](storage.md#session-cleanup).
- **Unarchive:** restores an archived session to active use. On an archived
  session, you can also click the **Unarchive** button over its composer.
- **Delete…:** permanently deletes a session's transcript and history from Ox's
  database. A session with children cannot be deleted until its children are
  deleted.

Select a session by clicking or tapping its row. Its ID appears in the browser
URL, so you can return directly to that session. On iPhone, use Back to return
from the session to the list.
