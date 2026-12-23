# Ur features

Ur is a local web app for running coding agents. You can work in several
sessions at once, delegate tasks to other agents, and close the browser without
stopping the work.

- [Implemented](#implemented) — available now.
- [UI prototypes](#ui-prototypes) — visible controls backed by sample data.
- [Planned](#planned) — proposals from the [draft roadmap](TODO.md).

## Implemented

### Workspaces and sessions

- Add a workspace by folder path. Ur remembers it in the browser.
  - Collapse workspace groups and distinguish same-named folders by path.
  - Remove empty workspaces without deleting their folders.
- Run concurrent sessions and switch between them without interrupting work.
  - Identify sessions by their first prompt and activity indicator.
  - See named child sessions beneath their parents.
  - Open a session directly by URL. The browser tab shows its title.
- Close a session and resume it later with a prompt.
- Archive an idle or stopped session with its children, read its history, and
  unarchive them together.

### Drafts and prompts

- Keep multiple text drafts. Each takes its label from its first line.
  - Choose or add a workspace and select an agent before sending.
  - Discard a draft or send it to create a session.
- Keep unsent session text across switches, reconnects, and refused sends.
- Press Return to send or Shift-Return to insert a line break.
- Send while the agent starts, or steer it during a running turn.
  - See pending inputs and distinguish your prompts from messages sent by Ur
    or another session.
  - Ur saves pending inputs until the agent takes them or you cancel them.
- Interrupt a turn without losing the conversation. Stopping drops waiting
  user prompts and pauses incoming agent messages until you prompt again.

### Agents and settings

- Choose a harness for each session.
  - Pi and Claude Code are built in.
  - Add Agent Client Protocol (ACP) agents in `~/.config/ur/config.json` by
    specifying a name, ID, command, arguments, and environment variables.
    Ur has integration tests for Goose.
- Change the model, reasoning effort, or other settings the harness offers
  while an existing session is idle or stopped.
  - Ur saves your choices across parking and restarts.
  - Agents resume saved conversations where the harness supports it.
- Use the harness's own file and shell tools. Pi and Claude Code provide
  read, write, edit, and shell commands.

### Delegation and coordination

Pi, Claude Code, and configured ACP agents have eight Ur session tools:

- `create_session` — start a named child agent with an initial task.
  - Children run independently. They receive the task, not a copy of the
    parent's conversation.
  - By default, a child inherits the parent's harness, settings, and working
    directory. The parent can choose another harness, directory, model, effort,
    or other setting. A child whose harness doesn't offer the choice stops and
    tells its parent what it does offer.
- `send_message` — exchange messages between a parent and its children.
  - Messages identify their sender and wake idle or parked recipients.
  - A user-stopped session refuses new messages and holds waiting messages
    and reports until the user sends another prompt.
- `interrupt_session` — end a child's current turn and drop the parent's untaken
  messages, with an optional replacement instruction.
  - Your own waiting prompts stay, and a session you stopped refuses it.
- `archive_session` and `unarchive_session` — put away a finished child, or
  bring it back. A session you stopped stays stopped.
- `list_agents` — discover the harnesses a child can run, with the models and
  other settings each one's latest session offered.
- `list_sessions` — discover non-archived sessions, their parent relationships,
  directories, harnesses, settings, and current states.
- `read_session` — page through another session's messages, answers, and tool
  calls, then inspect pending messages and the session's state. This view
  excludes tool results.

Children report each turn's answers, failures, or interruptions to their parent.
If you join a delegated turn, you get the reply and the parent gets a completion
notice. Children cannot start further sessions, and unrelated top-level sessions
cannot message each other.

### Transcript and navigation

- Read streaming, selectable Markdown replies with links and highlighted code.
- Expand reasoning and thinking summaries where the agent provides them.
- Inspect tool calls.
  - See the tool, its subject, and whether it is running, completed, failed,
    or cancelled.
  - Expand a call to see its arguments and results.
- See messages from other agents, interruptions, output limits, failures,
  and agent exits.
- Follow live output automatically.
  - Scroll up to pause following, then jump back to the latest entry.
  - Keep your reading position when expanding entries or revealing older history.
- Show, hide, or resize the sidebar. The app follows the system's light or
  dark appearance.

### Daemon, persistence, and recovery

- Run the web server on localhost. It connects to the per-user daemon, `urd`,
  over a private Unix socket.
  - The daemon checks client protocol versions and serves multiple clients.
  - Clients synchronize live sessions, show connection status, and reconnect
    automatically. Closing a browser does not stop an agent.
- Keep conversation history, session settings, and pending inputs in SQLite.
  Override the state and data directories with `UR_STATE_DIR` and `UR_DATA_DIR`.
- Park idle agents to release resources and restart them on the next input.
  The default timeout is ten minutes; `urd --park-after` takes milliseconds.
- Keep independent sessions usable when an agent fails or stalls.
- Shut down the daemon gracefully. On restart, Ur marks interrupted work,
  preserves completed tool results, and asks agents to continue without
  replaying prompts they already took.

## UI prototypes

These web controls use [sample data](web/src/web/samples.ts). They do not
control real agents or processes:

- Model and effort pickers for **new drafts**. The harness picker and settings
  for existing sessions are live.
- Manual, Auto, and YOLO permission modes, approval requests, and responses.
- The Processes panel, running-command indicators, and process stop controls.

**Do not rely on the permission controls to restrict an agent.** Ur launches
Claude Code with permission checks bypassed. The ACP adapter automatically
selects an allow option when the agent offers one.

## Planned

These are proposals, not commitments. See [TODO.md](TODO.md) for the detailed
checklist. Native macOS and iOS apps are outside the current scope.

### Workspaces and sessions

- Share registered workspaces across clients, customize their names, and
  confirm removal only when empty.
- Switch between Workspaces, Active, and Archived views.
  - Pin sessions, sort by recent activity, and show session age.
- Generate short titles in the background or rename sessions manually.
- Delete sessions permanently after confirmation.

### Drafts and follow-ups

- Save drafts across reloads and browser restarts, including workspace,
  settings, text, and images.
- Attach images by picker, paste, or drop.
  - Convert unsupported imports, preview or remove attachments, and send
    images without text.
- Keep typing during a send and recover failed sends alongside newer edits.
- Separate **Steer now** from **Queue for after this turn**.
  - Deliver queued prompts in order, one per turn.
  - Number, collapse, edit, and remove follow-ups, including their images.
- Add **Stop and Send** for replacement instructions and **Resume** to lift
  a user pause without sending a prompt.

### Harnesses, configuration, and skills

- Integrate Google Antigravity CLI, including subscription models, thinking
  levels, shared tools, skills, and quotas.
- Create an editable default configuration on first run.
  - Configure built-in executables, available models, effort labels, and defaults.
  - Populate drafts from the real model catalog and apply choices on first send.
- Accept setting changes during a turn. Show pending changes across clients,
  apply model and effort changes when idle, and apply permissions immediately.
- Make Claude thinking summaries optional and share agent instructions across
  harnesses.
- Add `/clear` and `/compact` where supported.
- Discover installed skills, complete slash commands, and expand arguments.
  - Provide an installable watch skill for reviewing sessions and their children.

### Ur-owned tools

- Replace harness-provided tools with a verified, session-bound set of Ur tools.
  Route approvals, execution, cancellation, and transcript updates through `urd`.
- Read and change files.
  - `read` — return numbered, paginated text.
  - `write` — create files and parent directories or replace whole files.
  - `edit` — replace an exact, unique match.
  - Serialize changes across sessions, reject stale edits, and return unified diffs.
- Search files with `glob` and `grep`, respecting ripgrep ignore rules.
- Bound reads, search results, and diffs, and indicate truncation.

### Permissions and user questions

- Enforce per-session permission modes across harnesses.
  - **Manual:** ask before changes and before reading or searching outside the
    working directory, accounting for symlinks.
  - **Auto:** apply local rules, send ambiguous cases to an OpenRouter decision
    model with redacted context, and ask the user if uncertain or unavailable.
  - **YOLO:** skip permission prompts, but still ask explicit user questions.
- Manage the server-side OpenRouter key from web settings.
- Present approvals oldest first. Allow, deny, or deny with feedback.
- Present structured questions with single or multiple choices, descriptions,
  previews, custom answers, and navigation between pages.
  - Preserve unfinished answers across session switches and reconnects.
  - Synchronize decisions across clients to avoid answering twice.

### Transcript, usage, and notifications

- Render Markdown in user prompts, highlight TOML, preview reasoning, and
  display prompt and tool images on demand.
- Show consistent tool labels, icons, relative paths, approval state, elapsed
  turn time, and inline pending inputs.
- Restore scroll position and expanded entries when reloading a transcript.
- Show context usage, token counts, subscription quotas, pace, and reset times.
- Distinguish unread, waiting, and background activity across clients.
  - Send browser notifications for approvals and completed turns.
  - Open the relevant session on click and clear stale notifications.
  - Let agents request attention with `notify_user`.

### Files, Git, and navigation

- Browse a folder tree and insert relative file paths into prompts.
  - Show the Git branch, line totals, modified files, and untracked files.
  - Refresh the tree and Git status as work progresses.
- Preview syntax-highlighted source and images in a read-only viewer.
  - Open file paths from tool calls, messages, and Markdown links.
  - Limit file access to the session, workspace, and associated checkouts.
- Open files in tabs beside chat.
  - Drag, reorder, and split tabs horizontally or vertically.
  - Resize nested panes, switch between Files and Processes, and restore each
    session's layout.
- Add keyboard shortcuts for sessions, drafts, tabs, interruptions, and approvals.

### Shell commands and background work

- `shell` — run labeled commands, detach on request or after five seconds,
  and report completion even after the turn ends.
- `shell_process` — list commands, inspect saved output, send or close stdin,
  and stop process groups.
  - Connect the Processes panel to real commands, with start times, elapsed
    times, exit codes, signals, and stop controls.
  - Keep background commands alive when agents park. Let users configure or
    disable automatic parking.
- `set_directory` — switch checkouts without restarting the harness. Move
  file operations, search, shell commands, Git status, and permission checks
  to the new directory together.

### Agent coordination

- Let agents inspect pending approvals.
- Extend delegation with configurable nesting depth, inherited permissions,
  and approval for outside directories.
- Let top-level agents start independent sessions and message one another.
- Show child activity through collapsed families and distinguish held, queued,
  and taken messages.

### Deployment and remote access

- Update the web app without interrupting running turns.
- Configure the daemon socket and individual storage paths. Seed workspaces
  on first launch.
- Warn when a harness loses saved context, preserve visible history, and let
  the user decide how to continue.
- Offer remote access on a configured port for future clients.
  - Pair with a code or QR scan and authenticate both ends over TLS.
  - Revoke access by disconnecting paired clients and rotating the code.
