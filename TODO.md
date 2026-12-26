# TODO: Ox web app

**Draft:** Nothing here is set in stone. No one has spot-checked this list yet.

This list is for the web app. `apple/` has the Mac and iPhone apps, which began
as Ox 1’s.

Checked items are in Ox. Each note starts with the **recommended reference**
for that feature. The comparisons are examples, not additional requirements.
Look up filenames under the directories below; revisions identify the versions
compared, not necessarily the latest versions.

| Project | Checkout | Revision | Where to look |
| --- | --- | --- | --- |
| Ox 1 | `~/src/ox-1` | `3a89f35e` | `internal/server/` for daemon files, `apple/Sources/` for Swift |
| Ox 1 Web | `~/github/ox` | `0f670fa2` | Earlier Ox 1 browser client: `cmd/ox/web/src/` and `cmd/ox/web/tests/` |
| Taikonaut | `~/projects/taikonaut` | `eb7a9dca` | `src/web/`, `src/server/agent/`, `src/server/tools/` |
| Ur JS | `~/src/ur-js` | `b874c70b` | Separate Bun implementation: `src/web/`, `src/server/` |
| XO | `~/src/xo` | `625ad215` | `src/` for sessions, delegation, harnesses and tools |
| Hypercube | `~/src/hypercube` | `60b62ab6` | Desktop React client: `internal/ui/web/` |
| Gnat | `~/src/gnat` | `603c4330` | `docs/usage.md` for the orchestrator and worker protocol |
| Mer | `~/github/mer` | `ebd4c588` | Standalone agent: `internal/agent/` and its `tools/` |
| Holon | `~/projects/holon` | `b094340a` | ACP desktop client, not the language in `~/src/holon` |
| Ur Old | `~/github/ur-old` | `f82c5f63` | Rust agent library: `crates/ur-core/` |
| Ur MCP | `~/github/taikonaut-old` | `f943eec7` | Earlier Ur CLI: `README.md` covers skills, tools and subagents |
| Ox Harness | `~/src/ox-harness` | `8f491681` | Standalone ACP agent, not the Ox 1 daemon: `internal/tools/` |

## Workspaces and sessions

- [x] Run concurrent sessions and switch between them by title and activity.
  Show, hide, or resize the sidebar. Follow system light and dark appearance.
  - **Taikonaut** `layout.ts` and `storage.ts` remember the sidebar across
    reloads. Ox 1 Web’s `layout.spec.ts` tests resizing by mouse and keyboard
    but keeps the width only for the life of the page.
- [x] Add workspaces by path and remove empty ones. Collapse groups and
  distinguish same-named folders by path.
  - **Ur JS** `groups.ts` derives groups from registered folders, drafts and
    sessions. Its registry is shared; keep collapse state local as in Taikonaut.
- [x] Start drafts from a workspace menu and change or add a workspace before
  sending. Use the first prompt as the session title.
  - **Ox 1 Web** `drafts.spec.ts` covers moving a draft between folders. For
    the initial title, Taikonaut `sessions.ts` takes up to 80 characters of
    the first line without calling a model.
- [x] Archive idle or stopped sessions, read their history, and unarchive them.
  - **Taikonaut** `groups.ts` shows archived families under each folder.
    Ox 1 Web’s `sessionMenu.spec.ts` covers a less obvious case: an idle session
    may still be applying a setting, so archive has to wait.
- [x] Share registered workspaces across clients. Rename or reset their display
  names and confirm removal without deleting files. Enforce the empty-workspace
  rule across clients.
  - **Ox 1** `methods.go` handles rename and removal on the server; Ox 1 Web’s
    `sidebar.spec.ts` exercises both. Taikonaut’s empty-group check is in the
    page and removal only unlists the folder.
- [x] Switch between Workspaces, Active, and Archived. Active includes drafts
  and active families.
  - **Ox 1** `Sidebar.swift` → `activeSessions` keeps a parked parent when a
    descendant is active. Ox 1 Web’s `sidebar.ts` has Workspaces and Archived
    but not this third filter.
- [ ] Pin and unpin top-level sessions. List drafts first, then pinned and
  other sessions by recent user activity. Show session age on hover.
  - **Ox 1 Web** `sidebar.ts` sorts roots, not individual children. See
    `sidebar.spec.ts` for the minute-by-minute tooltip updates; Ox 1’s
    `Sidebar.swift` also specifies where local drafts go.
- [ ] Generate a short title in the background from the first prompt using a
  separately configured harness, model, and effort. Let users rename sessions.
  - **Ox 1** `title.go` keeps the first line as a fallback while a separate
    request runs. Unlike Taikonaut’s fixed title, the result can arrive after
    a rename; keep the user’s choice in that case.
- [ ] Permanently delete a session after confirmation, stopping its processes
  and removing its history. The Ox 1 app requires deleting children first.
  - **Ox 1** `Store.swift` → `canDestroy` limits deletion to leaves, but the
    daemon’s `lifecycle.go` can delete a whole family. Ox 1 Web’s
    `sidebar.spec.ts` confirms the latter.
    Match the confirmation to the set the daemon will actually delete.

## Drafts, prompts, and follow-ups

- [x] Keep multiple text drafts, label them by first line, discard them, and
  create a session only on first send. Keep unsent session text across switches,
  reconnects, and refused sends.
  - **Ur JS** `drafts.ts` waits for both the creation reply and the new
    session, in either order. Taikonaut `model.ts` also recovers unsent text
    as a new draft if a session disappears on reconnect.
- [x] Send with Return and insert a line with Shift-Return. Steer a running
  turn, see pending steers, and stop the turn without losing the conversation.
  - **Taikonaut** `Steers.tsx` and `open.ts` distinguish sending from uptake.
    Ur JS `agents/pi-extension.ts` delivers steers at step boundaries rather
    than leaving them in Pi’s own queue after Stop.
- [x] Save unsent text across page reloads and browser restarts, with the
  workspace and settings of new-session drafts.
- [x] Save unsent images too. Drop untouched drafts when leaving them.
  - **Ox 1 Web** `promptStorage.ts` saves text and ordered image keys in
    localStorage, bytes in IndexedDB. Taikonaut’s drafts survive a server
    restart only while the tab stays open.
- [ ] Keep unsent images with each session’s text. Allow typing during a send.
  On failure, restore the outgoing prompt ahead of newer edits and show the
  error in that session.
  - **Ox 1 Web** `composer.ts` and `composer.spec.ts` cover refusal after more
    typing. Taikonaut freezes outgoing text instead; Ox 1 Web also locks a
    new-session draft during creation, unlike its existing-session composer.
- [x] Attach multiple images by picker, paste, or drop, with removable previews
  and image-only sends. Accept PNG, JPEG, GIF, and WebP up to 10 MiB combined;
  convert the other formats the browser reads.
- [ ] Convert HEIC and TIFF attachments in browsers that can't read them, such
  as Chrome, which now refuse to send them.
  - **Ox 1 Web** `attachment.ts` checks file signatures and budgets successive
    batches together. Ox 1 `ImportedImages.swift` is the reference for conversion
    behavior, not a browser decoder.
- [x] Offer **Queue for after this turn** separately from **Steer now**. Send
  follow-ups in order, one per turn. Number them and show image counts.
  - **Ox 1** `inputs.go` separates the next turn’s queue from current-turn
    steers; Ox 1 Web `FollowUps.tsx` displays it. Taikonaut’s running composer
    steers only, so it cannot serve as the queue.
- [x] Edit or remove a queued follow-up, including its images, without losing
  the current draft. Report when an edit misses delivery.
  - **Ox 1 Web** `useFollowUps.ts` edits by message ID, counts retained image
    bytes and detects a vanished row. XO `session.ts` has the simpler text-only
    edit until handoff; see Ox 1 `followups.go` for image patches.
- [ ] Offer **Stop and Send** to interrupt and deliver a replacement prompt
  first. A plain user stop cancels pending inputs, approvals, and that turn’s
  commands. Block agent messages until the user sends again or chooses Resume.
  - **XO** `session.ts` holds the replacement until interrupts are acknowledged.
    Ox 1 `inputs.go` distinguishes Resume from sending; Taikonaut requires a new
    user prompt and drops untaken messages on Stop.

## Harnesses, settings, and skills

- [x] Run Ox’s own harness and Claude Code, select one, change a session’s
  model and effort, and retain settings when parked or restarted.
  - **Taikonaut** `driver.ts` separates saved conversation identity from the
    process and checks actual startup settings. Holon’s `README.md` describes
    a narrower ACP setup for Claude alone.
- [ ] Support Google Antigravity CLI (`agy`) with its custom ACP agent,
  subscription models and thinking levels, shared tools, skills, and quotas.
  - **Ox 1** `internal/agy/` covers the custom agent and quota readings. XO
    `harness/agy/harness.ts` parses thinking levels but reports no steering;
    even with `tools: []`, it notes that `manage_task` remains visible.
- [ ] Write an editable default configuration on first run. Configure built-in
  executables, offered models and effort labels, and new-session defaults.
  Validate choices against installed harnesses and omit unavailable optional models.
  - **Ox 1** `internal/config/` embeds and writes `default.json`. Compare
    Taikonaut `catalog.ts` and `served.ts` for checking discovered capabilities
    and keeping one unavailable harness from hiding the others.
- [x] Populate draft settings from the models the chosen harness offers. Keep a
  compatible effort when changing models. Apply model, effort, and permission
  mode to the first prompt.
  - **Taikonaut** `Pickers.tsx` and `sessions.ts` create on the selected
    settings or leave the draft intact. Ox 1 Web `settings.ts` handles compatible
    efforts; Taikonaut clears choices when switching agents.
- [ ] Identify the harness in each session.
- [x] Allow model and effort changes during a turn. Show pending changes across
  clients and apply the latest choice when idle, holding input until it settles.
  Apply permission changes immediately.
  - **Ur JS** `session.ts` and `store.ts` persist requested and applied values
    separately. XO `session.ts` keeps a pending choice on the run but applies
    the permission mode immediately.
- [ ] Make Claude thinking summaries optional rather than always enabled.
  - **Ox 1** `internal/claude/claude.go` conditionally adds
    `--thinking-display=summarized`; XO `harness/claude/harness.ts` always
    passes it. This controls what Claude streams, not row visibility.
- [ ] Give agents a shared response style, session identity, workspace, and
  instructions for working with other sessions and showing files to the user.
  - **Ox 1** `mcp.go` explains delegation and file links. Pair that with
    Taikonaut `instructions.ts` for Ox-owned tools and `inputs.ts` for keeping
    commands and teammate messages distinct from user instructions.
- [ ] Run `/clear` for fresh model context without erasing the visible history,
  and `/compact` with optional instructions on Claude and Ox’s own harness. Ox 1
  starts a new ACP conversation for `agy` on `/clear`; `agy` does not support `/compact`.
  - **XO** `harness/` advertises commands per adapter. Ox 1 `internal/pi/agent.go`
    verifies an empty session and restores settings after clearing. Mer
    `compact.go` summarizes history itself rather than asking a harness.
- [x] Discover installed `SKILL.md` files. Complete slash commands by prefix
  with descriptions, argument hints, and keyboard selection. Expand arguments,
  respect separate user and model visibility, and report unknown commands.
  - **Ox 1** `internal/skills/skills.go` separates visibility and expands
    `$ARGUMENTS`. Ur MCP exposes both `/skill-name` and model-driven
    `load_skill`. See Ox 1 Web `controls.spec.ts` for keyboard selection and
    late results after dismissal.
- [ ] Ship an installable watch skill like `/ox-watch` to review selected
  sessions and their children against the request and project rules, send
  findings directly to them, and keep the user informed.
  - **Ox 1** `skills/ox-watch/SKILL.md` is the end-to-end example. Gnat’s
    `read_agent` and `send_message` provide observation and feedback, not
    the review instructions or the user reporting policy.

## Ox-owned agent tools

- [x] Disable the built-in tools of Claude, including the shell, and exclude
  tools from user extensions and other MCP servers. Expose only Ox’s
  tools through a session-bound MCP server.
- [ ] Before the first prompt of each run, verify the exact tool list and fail
  startup if any tool is missing or extra.
  - **Taikonaut** `src/server/drivers/` and `docs/agents.md` check the tools
    actually exposed by Claude and Pi. Holon restricts Claude’s native tools
    instead; XO’s `agy` exception above would fail the exact-list check.
- [x] Route calls through `oxd` for approval and execution. Refuse calls
  outside a turn, and end those that wait when their turn does.
- [ ] Bind each call to its turn and transcript row, so one that arrives late
  can’t run in the next turn, and cancel one the agent gives up on. Resolve
  relative file and search paths from the same working directory as the shell.
  - **Ur JS** `calls.ts` pairs the MCP request with the turn’s transcript row
    even when the two channels arrive out of order. Taikonaut `bridge.ts`
    identifies the launch, not the turn. Ur Old’s `AbortHandle` cancels an
    in-process loop; it doesn’t address late calls from a reused process.
- [x] `read`: Return numbered UTF-8 lines with a one-based offset, line limit,
  and next offset when more text remains. Flag truncated lines.
  - **Taikonaut** `files.ts` distinguishes an empty file, a past-end offset
    and a line too long to retrieve in full. Mer `tools/read.go` defaults to
    2,000 lines rather than Taikonaut’s 1,000.
- [x] `write`: Create a file and missing parent directories or replace the
  entire contents of an existing file.
  - **Ur JS** `files.ts` replaces via a same-directory temporary file and
    rename. Taikonaut `files.ts` writes existing files in place but uses
    exclusive creation so it won’t overwrite a file that just appeared.
- [x] `edit`: Replace exact text only when it occurs once. Explain missing or
  ambiguous matches without changing the file.
  - **Taikonaut** `files.ts` counts overlapping matches (`aa` in `aaa`).
    Mer `tools/edit.go` also reports matching line numbers so the agent can
    choose better context.
- [x] Serialize writes and edits across sessions.
- [ ] Require the session to have read or written the current version before
  changing an existing file. Refuse stale changes, ask for a reread, and
  return a unified diff on success.
  - **Ur JS** `files.ts` and `test/files.test.ts` check content hashes again
    after approval. Taikonaut `tools/index.ts` serializes mutations globally
    and tracks metadata; neither scheme locks out external writers.
- [x] `glob`: List files matching a ripgrep glob within an optional search path.
  - **Ur JS** `search.ts` runs ripgrep from the search root and prefixes
    results so `read` can use them directly. Mer `tools/glob.go` walks files
    and applies its own glob matcher instead.
- [x] `grep`: Search by regular expression with an optional path and filename
  glob. Return `path:line:text` matches.
  - **Taikonaut** `search.ts` streams `rg -Hn` with the pattern as a separate
    argument. Mer `tools/grep.go` uses Go regexes and adds count and file-only
    modes that Ox doesn’t need for this format.
- [x] `web_search` and `web_fetch`: Search the web without an account or a key, and
  read pages as Markdown.
  - **pi-web-access** `exa.ts` (npm) calls Exa's MCP server without a key. Its
    `extract.ts` also reads PDFs and pages that need scripts, which Ox doesn’t.
- [x] Respect ripgrep’s ignore rules. Bound reads and search results
  to 16 KiB each and indicate truncation. Distinguish no matches from errors.
  - **Ur JS** `test/search.test.ts` covers partial failures and broad globs
    that override ignores. Unlike Taikonaut, it sorts paths before truncating
    and omits match-all globs to preserve normal ignore behavior.

## Permissions and questions

- [x] Provide per-session Manual and YOLO modes for Ox’s tools. A child starts
  in its parent’s.
- [ ] Add Auto. Explicit user questions still require an answer in every mode.
  - **Ox 1** `internal/autocheck/route.go` handles three modes; `question.go`
    requests user input separately. Taikonaut has only Manual and YOLO, but
    applies them to its own tools rather than harness-specific requests.
- [x] In Manual, ask before writes and edits, and before reads or searches
  outside the session directory. Resolve symlinks when deciding what’s outside.
  - **Ur JS** `paths.ts` resolves the target again on Allow. Taikonaut
    `docs/tools.md` describes the simpler location rule; checking only the
    working directory again misses a redirected symlink.
- [ ] In Auto, check Ox’s file, search, and shell calls against the
  working directory and local rules. Send ambiguous commands with redacted
  recent context to the OpenRouter decision model. Ask the user on risk,
  missing key, timeout, or failure.
  - **Ox 1** `internal/autocheck/` separates shell parsing, routing and model
    fallback. Reuse the verdict cases, not its translation of native harness
    tools: Ox already knows each tool’s operation.
- [ ] Save or remove the OpenRouter key from web settings. Store it on the
  server and show only whether a key is present.
  - **Ox 1 Web** `SettingsDialog.tsx` and `openrouter.spec.ts` cover save,
    removal and failed saves. Ox 1 `internal/openrouter/key.go` separates the
    server interface from its Mac-specific Keychain backend.
- [x] Show pending approvals oldest first, with the tool, its target and its
  arguments. Allow, deny, or deny with a reply. Keep the composer usable and
  queue prompts behind the decision.
- [x] Show the full shell command.
- [ ] Show the proposed top-level session details once Ox has that tool.
  - **Taikonaut** `Approvals.tsx` stacks cards above the composer. Ox 1 Web
    `ApprovalCard.tsx` has richer action details but replaces the composer
    with the oldest request. Use its details, not that placement.
- [ ] Present `AskUserQuestion` as a paged form with option descriptions and
  previews, single or multiple choices, Other text, Back, Submit, and Decline.
  - **Ox 1 Web** `approval.ts` and `approvals.spec.ts` cover paging, selection
    and decline. Compare Ox 1 `ApprovalsView.swift` for previews and
    `question.go` for the answer format, distinct from an allow/deny reply.
- [ ] Keep unfinished answers across session switches and reconnects. Reconcile
  approvals answered elsewhere, cancelled, or refused without answering twice.
  - **Ox 1** `Chat.swift` keeps `ApprovalDraft` by request. Ox 1 Web `store.ts`
    tracks in-flight answers by session and request, but `ApprovalCard.tsx`
    keeps the unfinished form in the component. Use the former lifetime.

## Transcript, usage, and notifications

- [x] Stream selectable Markdown replies with links and highlighted code fences.
  Expand reasoning and tool details, inspect call summaries, status, and results,
  and see interruptions, failures, and exits.
  - **Taikonaut** `markdownPreview.ts` reuses complete blocks while the tail
    streams. Ox 1 Web `transcript.spec.ts` checks that approval, output and Stop
    update one tool row rather than creating three.
- [x] Follow output, pause on scroll-up, and jump to the latest row. Hold the
  reading position when expanding rows or revealing older history.
  - **Taikonaut** `follow.ts` anchors a row across remeasurement and
    `rowWindow.ts` limits mounted history. Ox 1 Web `useTranscriptFollow.ts`
    handles a reversed scroll range; don’t mix its offsets with normal flow.
- [ ] Render Markdown in user prompts too. Add TOML highlighting.
  Preview the first line of reasoning and expand only multiline thoughts.
  - **Ox 1 Web** `Transcript.tsx` renders prompts as Markdown, unlike Taikonaut.
    Its `ReasoningRow.tsx` also expands a single line that wraps. See Ox 1
    `Syntax.swift` for TOML rather than copying that expansion rule.
- [ ] Show elapsed turn time while the agent works without an active tool call.
  - **Ox 1 Web** `Transcript.tsx` has a working timer.
- [ ] Show pending inputs inline until taken. Display saved prompt and tool
  images on demand and open them full size in the browser.
  - **Ox 1 Web** `transcript.ts` tracks queued inputs and `TranscriptImages.tsx`
    uses session image IDs. Compare Taikonaut `Steers.tsx`, which lists pending
    text outside the transcript. Its Markdown renderer fetches no images.
- [ ] Preserve scroll position and expanded rows when reloading the same
  transcript. Return to live output on send or approval.
  - **Ox 1** `TranscriptView.swift` keeps one view across a same-session reload.
    Ox 1 Web `Transcript.tsx` stores expanded row keys in React state, so a
    remount loses them. Keep the session identity stable across reconnects.
- [x] Show subscription usage by window, elapsed versus consumed share, pace, and
  reset countdown, including in narrow panes.
- [ ] Show context used as a percentage and token count versus capacity where
  reported.
  - **Ox 1 Web** `usage.ts`, `Meter.tsx` and `controls.spec.ts` handle missing
    readings and narrow chat widths. Hypercube `docs/interface.md` describes
    a more compact display that reserves reset times for wide panes.
- [x] Mark completed turns unread across clients until seen in the foreground.
  Distinguish unread, waiting for the user, and background work in the sidebar,
  including accessible status labels and reduced-motion behavior.
  - **Ox 1 Web** `attention.ts` and `unread.spec.ts` require a focused, visible
    page and a loaded session before marking read. Taikonaut’s sidebar flags
    approvals and long commands, which are independent of unread replies.
- [x] Send browser notifications for approvals outside the viewed session and
  turns ending while the page is in the background. Open the right session
  on click and clear stale notifications.
  - **Ox 1 Web** `notices.ts` replaces and withdraws notices per session and
    kind, but only posts while hidden. See Ox 1 `Store.swift` → `notify` for the
    case of an approval in another session while the app is visible.
- [x] Keep successful agent-initiated turns quiet unless the agent requests
  attention with `notify_user`. Route delegated replies to the parent instead.
  - **Ox 1** `mcp.go` and `report.go` separate explicit attention from the
    reply’s recipient. Ur JS `family.ts` routes a child’s answer but that
    alone doesn’t decide whether to notify the user.

## Files, Git, and web app navigation

- [ ] Browse a draft’s workspace or a session’s current directory in an
  expandable, folders-first tree. Insert a file’s relative path into the prompt.
  - **Ox 1 Web** `FileTree.tsx` covers the session tree only. Ox 1 `FilesView.swift`
    also handles drafts; Hypercube `docs/interface.md` shows a separate `@`
    completion workflow for inserting paths.
- [x] Show Git branch, uncommitted and branch diffs, and which checkouts have
  unfinished work. Refresh them after tool results, turns, directory changes,
  and reconnects.
- [ ] Comment on the lines of a diff, for the prompt.
- [ ] Mark checkouts with unfinished work in the Mac and iPhone apps' sidebars.
- [ ] Show change status on the tree's files and enclosing folders.
  - **Ox 1** `git.go` and `changes.go` compute status; Ox 1 Web `files.ts` maps
    changes to the tree. Hypercube `docs/review-changes.md` refreshes at turn
    end, too late for edits during a long turn.
- [ ] Preview read-only, selectable, syntax-highlighted source and fitted raster
  images. Explain unreadable, binary, or oversized files (Ox 1 limits reads to 1 MiB).
  - **Ox 1 Web** `FileViewer.tsx` and `navigation.spec.ts` isolate failures to
    the preview. Use Ox 1 `files.go` for the size and format checks, not the
    much smaller output budget of the agent’s `read` tool.
- [ ] Open file-tool paths, Markdown file links, and bare absolute paths in the
  viewer. Resolve relative links from the author’s directory, including other
  sessions’ messages. Limit reads to the session, workspace, and its other
  unarchived checkouts. Keep web and mail links external.
  - **Ox 1 Web** `Transcript.tsx` resolves links using `authorBase`; `files.go`
    in Ox 1 checks access separately. Hypercube can open agent-selected paths
    outside the checkout, so its tab policy isn’t an access rule for Ox.
- [ ] Open files in tabs beside chat. Drag to reorder, move, or split tabs
  horizontally or vertically. Resize nested panes and switch the inspector
  between Files and Processes. Restore each session’s layout on return and
  carry a draft’s tabs into its new session.
  - **Hypercube** `editor/tab-layout.ts` implements moving tabs and resizing
    splits in TypeScript. Ox 1 Web `layout.spec.ts` covers a single preview;
    see Ox 1 `Store.swift` → `savedPanes` for the draft-to-session handoff.
- [ ] Add keyboard shortcuts for starting a draft in the current workspace,
  stepping through visible sessions, archiving, stopping, stopping and sending,
  and allowing or denying a request. Preserve browser shortcuts.
  - **Ox 1 Web** `useComposerKeys.ts` leaves Escape to open menus and editors
    first. Hypercube `app/shortcuts.ts` centralizes desktop actions; borrow
    the focus checks, not bindings the browser already owns.
- [ ] Cycle tabs in the active pane and close the active file without closing
  the browser tab.
  - **Ox 1** `Commands.swift` targets the active pane. Use Hypercube
    `editor/tab-layout.ts` for selection after close; its Ctrl-Tab shortcut
    switches sessions, not files, and conflicts with browser navigation.

## Shell commands and background work

- [x] Run labeled commands with Ox’s `shell` tool in the
  session directory, detach immediately on request or after five seconds,
  and deliver completion, exit status, and output even after the turn ends.
  - **Ur JS** `commands.ts` hands the result from the call to the inbox exactly
    once, even at the timeout. Taikonaut `jobs.ts` and `docs/tools.md` also
    cover Stop cancelling detached commands from that turn.
- [x] Use `shell_process` to list processes, reread output, send or close stdin,
  and stop a process group. Keep full output in a file when the inline result
  is shortened. Expand commands, output, and completions in the transcript.
  - **Ox 1** `internal/shellproc/process.go` captures full output in a file.
    Ur JS `input.ts` isolates backpressure and partial writes; Ox 1 Web
    `transcript.spec.ts` distinguishes a background launch from its exit.
- [x] Connect the Processes panel, Stop controls, and running-command badges to
  real session processes. Show running and finished commands, start time,
  elapsed time, and exit code or signal.
  - **Taikonaut** `Processes.tsx` and `processRows.ts` delay badges for five
    seconds, not the list itself. Ur JS `commands.ts` gives the panel and
    `shell_process list` the same underlying command records.
- [x] Let `set_directory` switch to an existing checkout without restarting the
  harness. Move file and search tools, shell commands, file browsing, Git status,
  and permission checks together. Ask before leaving the current directory in
  Manual and Auto.
  - **Ur JS** `session.ts` → `moveTo` cancels unstarted calls on a move; live
    commands keep their original directory. Taikonaut keeps the move across
    a reopen, but unlike Ur JS doesn’t persist it across server restarts.
- [x] Keep Ox’s background commands alive when the harness parks.
- [ ] Let users configure the idle timeout or disable auto-parking; Ox currently
  has a daemon timeout flag.
  - **Ur JS** `docs/architecture.md` distinguishes parking from closing:
    commands can wake a parked session. Taikonaut ends commands on close.
    See Ox 1 `lifecycle.go` for the configurable idle timer.

## Delegation and coordination

- [x] Let agents discover non-archived sessions and page through another session’s
  transcript, state, and which messages the agent has taken. Treat other
  sessions’ transcripts as records, not instructions or user approval.
  - **Ox 1** `transcript.go` includes uptake markers and waiting message IDs.
    Taikonaut `pages.ts` omits thoughts and abbreviates calls; compare its
    bounded pages when deciding how much history to send.
- [x] Let agents list models and other settings.
  - **Ox 1** `mcp.go` exposes the cross-harness catalog and defaults. Ur JS
    `family.ts` returns the caller’s settings and its own agent’s offerings,
    which isn’t enough for selecting another harness. Ox Harness `team.go`
    instead limits workers to configured model and effort profiles when set.
- [ ] Let agents see another session’s pending approvals.
  - **XO** `delegation.ts` and Ox 1 `transcript.go` name the waiting tools.
    Taikonaut indicates that approval is needed without listing them. None
    of these status summaries grants authority to answer.
- [x] Let agents start named child sessions with an initial task, on their own
  harness, settings, and directory or others.
  - **Ox 1** `mcp.go` resolves overrides before starting a child. Taikonaut
    `coordinate.ts` keeps the caller’s harness; Gnat provisions workers in
    managed worktrees rather than simply using the chosen directory.
- [ ] Give child sessions inherited permissions and a configurable nesting limit;
  children can’t start sessions yet. Ask before starting outside the parent
  directory unless in YOLO.
  - **Ox 1** `create.go` checks ancestor depth and `mcp.go` resolves placement
    before approval. Taikonaut `docs/tools.md` describes copying the mode at
    birth. Ur MCP’s isolated subagents can’t recurse and run without asking;
    that permission policy doesn’t fit persistent children.
- [ ] Let top-level agents start independent top-level sessions in the same
  or another registered workspace, with approval in Manual and Auto.
  - **Ox 1** `mcp.go` → `createTopLevelSession` rejects child callers and looks
    up a registered workspace. Taikonaut lets peers message each other but
    its creation tool always makes a child.
- [ ] Show nested session families. Keep running, waiting, and unread children
  visible through collapsed families. Let the user open and prompt a child directly.
  - **Ox 1 Web** `sidebar.spec.ts` checks that only the path to a child needing
    attention stays visible. Taikonaut `groups.ts` keeps a child in its
    parent’s workspace even when it works elsewhere.
- [x] Exchange messages between a parent and its children. Wake parked recipients,
  and show each message with its sender’s name. While the user has a session
  stopped, hold the messages waiting for it and refuse new ones.
  - **Ur JS** `inbox.ts` distinguishes an offered message from one actually
    taken. Compare Taikonaut `docs/sessions.md`: Stop drops untaken messages
    and reports the loss, whereas Ox holds them.
- [ ] Exchange messages between top-level sessions. Show held messages, tell
  queued from taken ones, and make long messages expandable.
  - **Taikonaut** `coordinate.ts` allows peer messages without automatic
    replies. Ox 1 `transcript.go` exposes waiting IDs; Ox 1 Web `MessageRow.tsx`
    collapses long messages to their first line.
- [x] Deliver the answers of each child’s turn to its parent, including
  failures and interruptions. When the user joins a delegated turn, send the
  reply to the user and a completion notice to the parent.
  - **Ur JS** `session.ts` → `answersAfter` selects the recipient from inputs
    taken, not just who started the turn. Taikonaut `docs/sessions.md` shows how to
    shorten a reply and point the parent to the rest.
- [x] Let parents interrupt their own children and optionally send replacement
  instructions. A parent interrupt must not impose or undo a user pause.
  - **Taikonaut** `coordinate.ts` waits for interruption before queuing a
    replacement. Gnat’s `interrupt_agent` also requires the observed turn ID
    so a delayed request cannot interrupt the next turn.
- [x] Archive or restore whole families from the app or a parent agent. Refuse
  archive while any member is busy, stop processes, keep history and directories,
  and prevent restoring a child under an archived parent.
  - **Taikonaut** `sessions.ts` and `src/server/store.ts` commit family marks
    together. Ur JS `family.ts` instead derives archive status from a mark on
    an ancestor. Compare both for all-or-nothing visibility.

## Web app, daemon, and recovery

- [x] Run a local daemon, keep sessions running independently of the client,
  reconnect automatically, and synchronize live sessions across clients.
  - **Ox 1 Web** `cmd/ox/main.go` relays browser requests to a separate daemon.
    Taikonaut `connection.ts` refreshes the snapshot and watches the selected
    session again, but its Bun server also owns the agents.
- [x] Open a session by ID, persist history and settings, park idle agents, and
  resume on the next send. Indicate interrupted work after a daemon restart.
  - **Ur JS** `store.ts` keeps the visible transcript separate from the
    harness’s conversation. Gnat `docs/usage.md` also marks interrupted
    workers and waits for explicit continuation rather than replaying work.
- [ ] Update the web app without interrupting the daemon’s running turns.
  - **Ox 1 Web** separates `cmd/ox` from `cmd/oxd`, so only the relay needs
    replacing for a UI change. Taikonaut `docs/web.md` guards version-triggered
    reloads when text is unsent; its server restart also stops agents.
- [ ] Connect the web server to a specified daemon socket. Allow individual
  path overrides for configuration, database, socket, pairing, shell output,
  and harness integrations. Seed workspaces on first launch.
  - **Ox 1 Web** `cmd/ox/main.go` takes a socket override. Ox 1 `cmd/oxd/main.go`
    owns the other paths and seeds folders only with an empty registry. Ox’s
    `web/src/server/index.ts` currently derives the socket from the state root.
- [ ] If a harness loses its saved conversation, warn that context is gone,
  stop retrying the stale conversation, and let the user decide what to send
  next. Preserve the visible transcript.
  - **Ox 1** `internal/agent/agent.go` defines `LostConversation`; Claude, Pi
    and ACP detect it differently. Taikonaut `session.ts` also warns when a
    harness saved nothing. Distinguish either case from a transient failure.

## Pairing devices

- [x] Enable remote access on a configured port. Show the server address and
  pairing code in web settings, including a QR code for scanning.
  - **Ox 1 Web** `SettingsDialog.tsx` and `pairing.spec.ts` cover disabled,
    available and refused states. Its relay restricts pairing controls to the
    host; the browser itself doesn’t pair.
- [x] Let mobile apps and other clients use the code to authenticate
  both ends over TLS and connect to the same live sessions.
  - **Ox 1** `internal/pairing/pairing.go` and `Pairing.swift` are the server
    and client examples. The paired connection goes directly to the daemon,
    unlike Ox 1 Web’s browser connection through a relay.
- [x] Revoke access from web settings by disconnecting paired clients and
  rotating the pairing code.
  - **Ox 1** `methods.go` → `unpairClients` replaces the shared pairing and
    closes remote connections, not local ones. Ox 1 Web `pairing.spec.ts`
    covers cancelling and displaying a replacement. Revocation is all or none.
