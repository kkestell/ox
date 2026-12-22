# TODO: Ur web app

**Draft:** Nothing here is set in stone. No one has spot-checked this list yet.

Ur’s client is a web app. Pairing codes are for future mobile apps and other
clients. There’s no native macOS or iOS app in scope.

This checklist adapts Ox’s workflows (`3a89f35e`) and Taikonaut’s approach to
agent tools for Ur. Checked items are already in Ur (`8013b81f`).

Ur’s web client uses [sample data](web/src/web/samples.ts) for draft model and
effort choices, permission modes, approvals, and processes.
Those controls don’t affect real agents yet.

## Workspaces and sessions

- [x] Run concurrent sessions and switch between them by title and activity.
  Show, hide, or resize the sidebar. Follow system light and dark appearance.
- [x] Add workspaces by path, remember them in the browser, and remove empty
  ones. Collapse groups and distinguish same-named folders by path.
- [x] Start drafts from a workspace menu and change or add a workspace before
  sending. Use the first prompt as the session title.
- [x] Archive idle or stopped sessions, read their history, and unarchive them.
- [ ] Share registered workspaces across clients. Rename or reset their display
  names and confirm removal without deleting files. Enforce the empty-workspace
  rule across clients.
- [ ] Switch between Workspaces, Active, and Archived. Active includes drafts,
  pinned sessions, and active families.
- [ ] Pin and unpin top-level sessions. List drafts first, then pinned and
  other sessions by recent user activity. Show session age on hover.
- [ ] Generate a short title in the background from the first prompt using a
  separately configured harness, model, and effort. Let users rename sessions.
- [ ] Permanently delete a session after confirmation, stopping its processes
  and removing its history. The Ox app requires deleting children first.

## Drafts, prompts, and follow-ups

- [x] Keep multiple text drafts, label them by first line, discard them, and
  create a session only on first send. Keep unsent session text across switches,
  reconnects, and refused sends.
- [x] Send with Return and insert a line with Shift-Return. Steer a running
  turn, see pending steers, and stop the turn without losing the conversation.
- [ ] Save nonempty new-session drafts across page reloads and browser restarts,
  including text, images, workspace, and settings. Drop untouched drafts when
  leaving them.
- [ ] Keep unsent images with each session’s text. Allow typing during a send.
  On failure, restore the outgoing prompt ahead of newer edits and show the
  error in that session.
- [ ] Attach multiple images by picker, paste, or drop, with removable previews
  and image-only sends. Accept PNG, JPEG, GIF, and WebP up to 10 MiB combined;
  convert imports such as HEIC photos and clipboard TIFFs.
- [ ] Offer **Queue for after this turn** separately from **Steer now**. Send
  follow-ups in order, one per turn. Number them, show image counts, and
  collapse long queues.
- [ ] Edit or remove a queued follow-up, including its images, without losing
  the current draft. Up in an empty prompt edits the last one. Report when an
  edit misses delivery or the remaining queue is discarded.
- [ ] Offer **Stop and Send** to interrupt and deliver a replacement prompt
  first. A plain user stop cancels pending inputs, approvals, and that turn’s
  commands. Block agent messages until the user sends again or chooses Resume.

## Harnesses, settings, and skills

- [x] Run Pi and Claude Code, select a harness, change a session’s model and
  effort, and retain settings when parked or restarted. Ur also runs configured
  ACP agents; that alone does not provide Ox’s Antigravity integration.
- [ ] Support Google Antigravity CLI (`agy`) with its custom ACP agent,
  subscription models and thinking levels, shared tools, skills, and quotas.
- [ ] Write an editable default configuration on first run. Configure built-in
  executables, offered models and effort labels, and new-session defaults.
  Validate choices against installed harnesses and omit unavailable optional models.
- [ ] Populate draft settings from the real model catalog grouped by harness.
  Keep a compatible effort when changing models. Apply model, effort, and
  permission mode to the first prompt and identify the harness in each session.
- [ ] Allow model and effort changes during a turn. Show pending changes across
  clients and apply the latest choice when idle, holding input until it settles.
  Apply permission changes immediately.
- [ ] Make Claude thinking summaries optional rather than always enabled.
- [ ] Give agents a shared response style, session identity, workspace, and
  instructions for working with other sessions and showing files to the user.
- [ ] Run `/clear` for fresh model context without erasing the visible history,
  and `/compact` with optional instructions on Claude and Pi. Ox starts a new
  ACP conversation for `agy` on `/clear`; `agy` does not support `/compact`.
- [ ] Discover installed `SKILL.md` files. Complete slash commands by prefix
  with descriptions, argument hints, and keyboard selection. Expand arguments,
  respect separate user and model visibility, and report unknown commands.
- [ ] Ship an installable watch skill like `/ox-watch` to review selected
  sessions and their children against the request and project rules, send
  findings directly to them, and keep the user informed.

## Ur-owned agent tools

- [ ] Disable every harness’s built-in tools, including its shell, and exclude
  tools from user extensions and other MCP servers. Expose only Ur’s tools
  through a session-bound MCP server. Before the first prompt of each run,
  verify the exact tool list and fail startup if any tool is missing or extra.
- [ ] Route calls through `urd` for approval, execution, cancellation, and
  transcript updates. Bind calls to the current session and turn. Resolve
  relative file and search paths from the same working directory as the shell.
- [ ] `read`: Return numbered UTF-8 lines with a one-based offset, line limit,
  and next offset when more text remains. Flag truncated lines.
- [ ] `write`: Create a file and missing parent directories or replace the
  entire contents of an existing file.
- [ ] `edit`: Replace exact text only when it occurs once. Explain missing or
  ambiguous matches without changing the file.
- [ ] Serialize writes and edits across sessions. Require the session to have
  read or written the current version before changing an existing file. Refuse
  stale changes, ask for a reread, and return a unified diff on success.
- [ ] `glob`: List files matching a ripgrep glob within an optional search path.
- [ ] `grep`: Search by regular expression with an optional path and filename
  glob. Return `path:line:text` matches.
- [ ] Respect ripgrep’s ignore rules. Bound reads, search results, and diffs
  to 16 KiB each and indicate truncation. Distinguish no matches from errors.

## Permissions and questions

- [ ] Provide per-session Manual, Auto, and YOLO modes across harnesses.
  Manual asks about non-exempt actions; YOLO skips permission prompts.
  Explicit user questions still require an answer in every mode.
- [ ] In Manual, ask before writes and edits, and before reads or searches
  outside the session directory. Resolve symlinks when deciding what’s outside.
- [ ] In Auto, check Ur’s file, search, and shell calls against the
  working directory and local rules. Send ambiguous commands with redacted
  recent context to the OpenRouter decision model. Ask the user on risk,
  missing key, timeout, or failure.
- [ ] Save or remove the OpenRouter key from web settings. Store it on the
  server and show only whether a key is present.
- [ ] Show pending approvals oldest first, with the tool, subject, full shell
  command or proposed top-level session details. Allow, deny, or deny with a
  reply. Keep the composer usable and queue prompts behind the decision.
- [ ] Present `AskUserQuestion` as a paged form with option descriptions and
  previews, single or multiple choices, Other text, Back, Submit, and Decline.
- [ ] Keep unfinished answers across session switches and reconnects. Reconcile
  approvals answered elsewhere, cancelled, or refused without answering twice.

## Transcript, usage, and notifications

- [x] Stream selectable Markdown replies with links and highlighted code fences.
  Expand reasoning and tool details, inspect call summaries, status, and results,
  and see interruptions, failures, and exits.
- [x] Follow output, pause on scroll-up, and jump to the latest row. Hold the
  reading position when expanding rows or revealing older history.
- [ ] Render Markdown in user prompts too. Add TOML highlighting.
  Preview the first line of reasoning and expand only multiline thoughts.
- [ ] Give Ur’s tools consistent labels and icons. Show paths relative
  to the working directory, mark calls awaiting approval, and show elapsed
  turn time while the agent works without an active tool call.
- [ ] Show pending inputs inline until taken. Display saved prompt and tool
  images on demand and open them full size in the browser.
- [ ] Preserve scroll position and expanded rows when reloading the same
  transcript. Return to live output on send or approval.
- [ ] Show context used as a percentage and token count versus capacity where
  reported. Show subscription usage by window, elapsed versus consumed share,
  pace, and reset countdown, including in narrow panes.
- [ ] Mark completed turns unread across clients until seen in the foreground.
  Distinguish unread, waiting for the user, and background work in the sidebar,
  including accessible status labels and reduced-motion behavior.
- [ ] Send browser notifications for approvals outside the viewed session and
  turns ending while the page is in the background. Open the right session
  on click and clear stale notifications.
- [ ] Keep successful agent-initiated turns quiet unless the agent requests
  attention with `notify_user`. Route delegated replies to the parent instead.

## Files, Git, and web app navigation

- [ ] Browse a draft’s workspace or a session’s current directory in an
  expandable, folders-first tree. Insert a file’s relative path into the prompt.
- [ ] Show Git branch, added and removed line totals, and change status on files
  and enclosing folders, including untracked files. Refresh the visible tree
  and changes after tool results, turns, directory changes, and reconnects.
- [ ] Preview read-only, selectable, syntax-highlighted source and fitted raster
  images. Explain unreadable, binary, or oversized files (Ox limits reads to 1 MiB).
- [ ] Open file-tool paths, Markdown file links, and bare absolute paths in the
  viewer. Resolve relative links from the author’s directory, including other
  sessions’ messages. Limit reads to the session, workspace, and its other
  unarchived checkouts. Keep web and mail links external.
- [ ] Open files in tabs beside chat. Drag to reorder, move, or split tabs
  horizontally or vertically. Resize nested panes and switch the inspector
  between Files and Processes. Restore each session’s layout on return and
  carry a draft’s tabs into its new session.
- [ ] Add keyboard shortcuts for starting a draft in the current workspace,
  stepping through visible sessions, archiving, stopping, stopping and sending,
  and allowing or denying a request. Preserve browser shortcuts.
- [ ] Cycle tabs in the active pane and close the active file without closing
  the browser tab.

## Shell commands and background work

- [ ] Run labeled commands with Ur’s `shell` tool in the
  session directory, detach immediately on request or after five seconds,
  and deliver completion, exit status, and output even after the turn ends.
- [ ] Use `shell_process` to list processes, reread output, send or close stdin,
  and stop a process group. Keep full output in a file when the inline result
  is shortened. Expand commands, output, and completions in the transcript.
- [ ] Connect the Processes panel, Stop controls, and running-command badges to
  real session processes. Show running and finished commands, start time,
  elapsed time, and exit code or signal.
- [ ] Let `set_directory` switch to an existing checkout without restarting the
  harness. Move file and search tools, shell commands, file browsing, Git status,
  and permission checks together. Ask before leaving the current directory in
  Manual and Auto.
- [ ] Keep Ur’s background commands alive when the harness parks. Let users
  configure the idle timeout or disable auto-parking; Ur currently has a daemon
  timeout flag.

## Delegation and coordination

- [x] Let Claude and ACP agents discover non-archived sessions and page through
  another session’s transcript, state, and which messages the agent has taken.
  Treat other sessions’ transcripts as records, not instructions or user approval.
- [ ] Let agents list models, settings, and defaults, and see another session’s
  pending approvals.
- [x] Let Claude and ACP agents start named child sessions with an initial task,
  on their own harness, settings, and directory or another harness and directory.
- [ ] Give Pi the tools Claude and ACP agents have to start, message, list, and
  read sessions. Add inherited permissions, model and effort overrides, and a
  configurable nesting limit; children can’t start sessions yet. Ask before
  starting outside the parent directory unless in YOLO.
- [ ] Let top-level agents start independent top-level sessions in the same
  or another registered workspace, with approval in Manual and Auto.
- [ ] Show nested session families. Keep running, waiting, and unread children
  visible through collapsed families. Let the user open and prompt a child directly.
- [x] Exchange messages between a parent and its children. Wake parked recipients,
  and show each message with its sender’s name. While the user has a session
  stopped, hold the messages waiting for it and refuse new ones.
- [ ] Exchange messages between top-level sessions. Show held messages, tell
  queued from taken ones, and make long messages expandable.
- [x] Deliver the answers of each child’s turn to its parent, including
  failures and interruptions. When the user joins a delegated turn, send the
  reply to the user and a completion notice to the parent.
- [ ] Let parents interrupt their own children and optionally send replacement
  instructions. A parent interrupt must not impose or undo a user pause.
- [ ] Archive or restore whole families from the app or a parent agent. Refuse
  archive while any member is busy, stop processes, keep history and directories,
  and prevent restoring a child under an archived parent.

## Web app, daemon, and recovery

- [x] Run a local daemon, keep sessions running independently of the client,
  reconnect automatically, and synchronize live sessions across clients.
- [x] Open a session by ID, persist history and settings, park idle agents, and
  resume on the next send. Indicate interrupted work after a daemon restart.
- [ ] Update the web app without interrupting the daemon’s running turns.
- [ ] Connect the web server to a specified daemon socket. Allow individual
  path overrides for configuration, database, socket, pairing, shell output,
  and harness integrations. Seed workspaces on first launch.
- [ ] If a harness loses its saved conversation, warn that context is gone,
  stop retrying the stale conversation, and let the user decide what to send
  next. Preserve the visible transcript.

## Pairing for future clients

- [ ] Enable remote access on a configured port. Show the server address and
  pairing code in web settings, including a QR code for scanning.
- [ ] Let future mobile apps and other clients use the code to authenticate
  both ends over TLS and connect to the same live sessions.
- [ ] Revoke access from web settings by disconnecting paired clients and
  rotating the pairing code.
