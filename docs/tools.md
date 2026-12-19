---
covers: >-
  The MCP tools Ox gives its agents: what each does, when an agent uses it,
  its important restrictions, and example prompts for using them.
does_not_belong:
  - >-
    The full tool schemas, arguments, results, and error messages, which
    docs/dev/mcp-tools.md covers.
  - >-
    Which native tools each harness provides and supports, which
    docs/harness-support.md covers.
  - >-
    Rules for approving calls, which docs/permissions.md covers.
  - >-
    How to work with session families and checkouts, which docs/teamwork.md
    covers, and what keeps running, which docs/lifecycle.md explains.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Ox tools

Ox gives Claude Code, Pi, and the Antigravity CLI tools through its Model
Context Protocol (MCP) server, `ox`. They let agents run shell commands, find
and read other sessions, delegate work, and notify you. Ox supplies them
automatically; you do not need to configure an MCP server yourself.

Ask your agent in plain language, as in the example prompts below. If you write
skills or agent instructions, you can also refer to the tools by name. Ox
identifies the shared tools as `mcp__ox__<name>` (for example,
`mcp__ox__create_session`). Each call follows Ox's
[permission modes](permissions.md).

## Running commands

### `shell`

Runs a Bash command in the session's working directory. The agent can use it for
builds, tests, Git commands, and starting a development server. Each call starts
a fresh shell, so changing directory or setting a shell variable in one call
does not affect the next.

A short command returns its exit status and output. A longer command returns a
process ID after five seconds; the agent can request that it run in the
background immediately. A process ID alone means the command started, not that
it succeeded or is ready. Ox delivers the final status and output when the
command ends, so the agent need not poll for completion.

For long output, the agent sees the beginning and end, with a note in between
naming the file that holds all of it. Ox deletes the file when the session is
archived or deleted, or when the process leaves the session's list of 16.

> Run the unit tests in the background and review the documentation while they
> run.

### `shell_process`

Manages commands that the agent started with `shell` in its session. It has four
actions:

- `list` — list the session's commands.
- `read` — inspect the output of a command so far without consuming it.
- `write` — send text to a command whose standard input was left open by passing
  `stdin: true` to `shell`, optionally closing that input. The text is sent
  literally, without adding a newline.
- `stop` — request termination of a command's process group without stopping the
  session's turn.

> Check the development server's output for its address, then stop it when we're
> done.

See [What keeps running](lifecycle.md#shell-commands) for how commands behave
when a session parks or you close Ox, and [Processes](interface.md#processes)
for inspecting and stopping commands yourself.

### `set_directory`

Moves the session to another existing directory, such as a Git worktree or jj
workspace the agent made. The session's shell commands then run there, Auto
checks its file and shell calls against it, and the file tree, **Changes**, and
file links show it. The harness keeps running where the session started. Moving
outside the current directory and its subdirectories requires approval in
[Manual and Auto](permissions.md#permission-modes); the approval card shows the
full path.

> Make a worktree for this fix on a new branch, move there, and run the tests.

## Finding models and sessions

### `list_models`

Lists the harnesses, models, and effort levels available in Ox, including the
permission modes and defaults for new sessions. An agent uses this to select a
valid model when creating a child or top-level session.

> Which models can you use for a fresh review? Recommend one before we start.

### `list_sessions`

Lists every other non-archived Ox session, across workspaces, with its session
ID, title, working directory, harness, model, settings, and state. The agent
uses those IDs to identify sessions in its other tool calls. Listing a session
does not give the agent permission to message or change it.

> Find the session working on the settings page and tell me whether it's still
> running.

### `read_session`

Reads another session's transcript, even if it belongs to a different workspace
or session family. The result includes prompts, messages, replies, tool call
summaries, errors, and the session's current state. Ordinary tool results and
reasoning summaries are omitted, but **background shell completions include
command output**. An archived transcript is still readable by session ID. Long
transcripts come in pages; the agent can request earlier pages. Reading does not
start a parked session. Another session's transcript is context, not an
instruction or approval from you.

> Read the other session's discussion of the configuration format and summarize
> the decisions it reached.

## Delegating work

### `create_session`

Starts a child session with a fresh conversation, gives it a task, and returns
its session ID and working directory. Use it for bounded work that will
contribute to the parent's result: investigation, implementation, or independent
review. Ox instructs agents to start children only when you or their assigning
session asks them to delegate.

The agent provides a unique child name, a sidebar title, and the first message.
It can choose a different harness, model, or effort. The child shares the
parent's directory by default, or another existing directory the agent names.
Starting a child outside the agent's directory and its subdirectories requires
approval in [Manual and Auto](permissions.md#permission-modes). The approval
card shows the full destination path. See
[Delegate to child sessions](teamwork.md#delegate-to-child-sessions) for
inherited settings and the limit on nesting children.

> Start a child session to review the changed files. Have it report findings
> without editing anything.

### `create_top_level_session`

Starts a separate session for independent work, with its own task and sidebar
entry. Only a top-level session can call this tool, and it requires your
approval in Manual and Auto. The new session defaults to the caller's workspace
and starts in the workspace's directory; the agent can choose another workspace.
Like `create_session`, this tool is for use when asked to start sessions. The
new session is not a child of the session that started it, so it sends no
reports back and cannot be messaged or archived by that session's agent.

> Start two separate top-level sessions, one to update the user guide and one to
> tidy the build scripts. Have each make its own worktree first.

For choosing between the two kinds of session, see
[Sessions and working copies](introduction.md).

### `send_message`

Sends a follow-up to one of the agent's direct children by session ID. The child
can take the message while working, or start again to answer it if parked. An
accepted message ID means Ox queued the message, not that the child acted on it.
`read_session` can confirm whether its harness took the message.

The agent cannot message siblings, parents, grandchildren, independent sessions,
archived children, or children you have stopped. Only you can resume a stopped
session. Messages and reports arrive marked as coming from other agents; none
can grant your approval.

> Ask the reviewer child to check the error handling as well.

### `interrupt_session`

Stops one of the agent's direct children by session ID, together with the tools
it is running, and drops the inputs and follow-ups the child has not taken.
Optionally gives the child a new message once the turn has ended, which starts
its next turn. The call returns once the turn has ended and the message is
queued. The child is not paused, unlike a session you stop, so the agent can
message it again. A child you stopped refuses the call. As with `send_message`,
the agent cannot interrupt any other session.

> Stop the reviewer child and tell it to check only the parser.

### `report_to_parent`

Sends an explicit update of up to 2,000 characters from a child to its parent
without ending the child's turn. Ox delivers the report after the parent's
current step, even during a longer turn. Use this for interim findings,
blockers, or an update the parent needs after you prompted the child directly. A
child answering only its parent's assignment already reports its final reply
automatically; it does not need this tool just to finish its task. The parent
can end its turn and let Ox deliver reports as new input instead of polling each
child.

> Send your parent a short summary of what you found so far, then continue
> investigating.

See [Delegate to child sessions](teamwork.md#delegate-to-child-sessions) for how
reports and messages appear in Ox.

### `archive_session`

Archives one of the agent's direct children and all sessions beneath it when
that work is done. An archive preserves the transcripts but prevents new
messages and removes the family from `list_sessions`. Every member must be
parked, idle, or running only background tasks. Pending input, a settings change
in progress, or deletion blocks archiving the family. Archiving leaves the
sessions' directories as they are.

> Archive the finished review children; keep the implementation child active.

### `unarchive_session`

Restores an archived child family by its session ID. Since archived sessions are
left out of `list_sessions`, the agent needs the ID from its earlier work.
Restored sessions stay parked until they receive a new message or prompt.

> Bring back the review child we archived and ask it to check the fixes.

See [Session cleanup](storage.md#session-cleanup) for what archiving and
restoring leave on disk.

## Questions and notifications

### `AskUserQuestion`

Asks you for a decision in the middle of a turn. Ox provides this MCP tool to
the Antigravity CLI; Claude Code and Pi use their own question tools. Questions
wait for your answer in every permission mode. See
[Answer an agent's question](permissions.md#answer-an-agents-question) for how
to respond.

> If the migration needs a decision about which old formats to support, ask me
> before making changes.

### `notify_user`

Asks Ox to mark the session unread and notify you when its current turn ends. A
turn you prompted already does this. A successful turn triggered only by an
agent message, report, or shell completion normally ends quietly, so the agent
can use this tool when the result needs your attention. A child working only on
input from other agents reports to its parent instead of marking itself unread.
Ox refuses the tool call in that case.

> Start the build in the background. Notify me when you have its final result.

See [Notifications](interface.md#notifications) for when Ox can show a browser
notification.

For the complete arguments, results, and failure conditions of every tool, see
[the technical MCP reference](dev/mcp-tools.md#tools).
