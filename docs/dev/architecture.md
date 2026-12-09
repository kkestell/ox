---
owns: >-
  The processes Ox runs and how they connect, the components of `oxd` and the
  boundaries between them, who owns each piece of state, and the rules that
  hold across components.
leaves:
  protocol.md: The messages, methods, updates, and errors `oxd` serves.
  web-client.md: The web client's modules, state, routes, layouts, and
    conventions.
  harnesses/: How Claude Code and Pi behave.
  shell-rules.md: Auto's shell rules.
  ../storage.md: Where Ox's files and keys live.
---

# Ox architecture

Ox is four programs (see [Development](../../README.md#development) for build
commands):

- **`oxd`**: the daemon. It owns workspaces, sessions, persistence, and harness
  processes, and serves the [protocol](protocol.md) to its clients.
- **`ox-mcp`**: the stdio MCP forwarder `oxd` gives each harness so it can reach
  Ox's inter-session tools.
- **`ur`**: Ox's built-in OpenRouter harness, which `oxd` runs for each running
  Ur session.
- **`ox`**: the HTTP server that embeds the web client and [relays](#web-relay)
  each browser page to `oxd`.

## Runtime overview

```mermaid
flowchart LR
  browser["Web client (browser)"]
  relay["ox (web relay)"]
  oxd["oxd (daemon)"]
  db[("SQLite (ox.db)")]
  claude["Claude Code (claude -p)"]
  oxmcp["ox-mcp (stdio forwarder)"]
  ur["ur (OpenRouter + local shell)"]
  pi["Pi (pi --mode rpc)"]
  urfiles[("Ur JSONL files")]

  browser -- "HTTP (SSE and POST)" --> relay
  relay -- "Unix socket (JSON-RPC 2.0)" --> oxd
  oxd --> db
  oxd -- "stream-json" --> claude
  claude -- "MCP stdio" --> oxmcp
  oxmcp -- "Unix socket (mcp/attach)" --> oxd
  oxd -- "JSON lines on stdio" --> ur
  ur -- "MCP stdio" --> oxmcp
  ur --> urfiles
  oxd -- "JSON lines on stdio" --> pi
  pi -- "MCP stdio" --> oxmcp
```

## Packages

The server and each harness meet at the `internal/agent` interface; `cmd/oxd`
gives the server each harness by name. `cmd/ur` is a separate program: `oxd`
links Ur's adapter and wire protocol, not its engine.

```mermaid
flowchart TD
  ox["cmd/ox"]
  oxmcp["cmd/ox-mcp"]
  oxd["cmd/oxd"]
  urcmd["cmd/ur"]
  autoeval["cmd/autoeval"]
  paths["internal/paths"]
  config["internal/config"]
  store["internal/store"]
  claude["internal/claude"]
  children["internal/children"]
  fake["internal/fake"]
  ur["internal/ur"]
  pi["internal/pi"]
  engine["internal/ur/engine"]
  wire["internal/ur/wire"]
  process["internal/process"]
  server["internal/server"]
  jsonrpc["internal/jsonrpc"]
  agent["internal/agent"]
  skills["internal/skills"]
  autocheck["internal/autocheck"]
  openrouter["internal/openrouter"]
  pairing["internal/pairing"]

  ox --> paths
  ox --> config
  ox --> jsonrpc
  oxd --> paths
  oxd --> config
  oxd --> store
  oxd --> children
  oxd --> claude
  oxd --> ur
  oxd --> pi
  oxd --> server
  oxd --> agent
  oxd --> autocheck
  oxd --> openrouter
  oxd --> pairing
  pairing --> jsonrpc
  config --> agent
  store --> agent
  claude --> agent
  claude --> process
  claude --> children
  claude --> autocheck
  fake --> agent
  ur --> agent
  ur --> process
  ur --> children
  ur --> wire
  ur --> openrouter
  pi --> agent
  pi --> process
  pi --> children
  pi --> autocheck
  process --> agent
  process --> children
  urcmd --> engine
  autoeval --> autocheck
  engine --> wire
  engine --> agent
  engine --> autocheck
  wire --> agent
  autocheck --> agent
  server --> config
  server --> store
  server --> jsonrpc
  server --> agent
  server --> skills
  server --> autocheck
  server --> openrouter
  server --> pairing
```

| Package        | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/ox-mcp`   | Bridging a harness's stdio MCP client to `oxd`'s socket for one session: attaching, then copying lines in both directions.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `cmd/ox`       | Serving the web client and [relaying](#web-relay) each page to `oxd`'s socket.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `cmd/ur`       | Running the `ur` program, which `oxd` starts for each running Ur session and for each one-shot Ur request.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `cmd/autoeval` | Measuring `autocheck` against Bash calls mined from Claude Code's auto-mode transcripts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `cmd/oxd`      | Resolving socket, database, and config paths, checking configured harnesses, and holding the socket until sessions stop and every process in `children` exits. A second stop signal ends `children` and exits at once. With `-menu-bar`, it binds the socket, then shows a menu bar item on the main thread while it serves; Show Ox opens `web_address` in the default browser, and Quit unloads `ox`'s launch agent and sends `oxd` SIGINT, the same stop signal. A second Quit ends `children` and exits at once with status 0, so launchd leaves `oxd` stopped. |
| `paths`        | Resolving Ox's file locations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `skills`       | Scanning installed skill files, deciding their names and visibility, and expanding explicit invocations.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `config`       | Writing the built-in default to a missing config file, loading each harness's models and efforts, the defaults, and the titling model, and validating settings against them.                                                                                                                                                                                                                                                                                                                                                                                        |
| `server`       | Client and MCP connections, each session's goroutine and agent, method dispatch, and error codes. Each connection writes through its own queue so sessions never wait on a client.                                                                                                                                                                                                                                                                                                                                                                                  |
| `store`        | SQLite database of workspaces, sessions, `children`, `worktrees`, `worktree_branches`, `archived`, `pinned`, `titles`, `reads`, session events, and images, held exclusively through an adjacent lock file from open to close.                                                                                                                                                                                                                                                                                                                                      |
| `jsonrpc`      | Request validation and the response and notification types.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `agent`        | The `Agent` interface, the `Harness` of `Start`, one-shot `Ask`, and config checks, options, and shared updates, snapshots, settings, and errors. The harnesses share its kill and startup limits and lost-conversation notice; Claude and Pi share its instruction-file directory walk.                                                                                                                                                                                                                                                                            |
| `children`     | The set of child processes `oxd` waits for on shutdown and ends on a second stop signal: a harness receives SIGTERM, on which it ends its tool processes, and any other process is killed. A process joins on start and leaves once reaped; none can start after the set is killed.                                                                                                                                                                                                                                                                                 |
| `process`      | A harness process on pipes `oxd` owns: each stdout line delivered as an event without blocking the reader, stderr logged with its tail kept, and the exit delivered after the last line.                                                                                                                                                                                                                                                                                                                                                                            |
| `claude`       | The Claude Code harness: launching and initializing `claude`, its stream-json wire format, and its `Agent` state machine.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ur`           | Ur's harness in `oxd`: starting `ur` and adapting its reports to an `Agent`, and running `ur -ask`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pi`           | The Pi harness: starting `pi --mode rpc` with Ox's extension, adapting Pi's RPC records to an `Agent`, routing its tool calls, checking its models at startup, and running `pi -p`.                                                                                                                                                                                                                                                                                                                                                                                 |
| `ur/wire`      | The line protocol between `oxd` and `ur`: commands on `ur`'s stdin and events on its stdout.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `autocheck`    | Each permission mode's routing of a tool call, Auto's bash rules that run, judge, or ask a shell command, and the decision model client for the commands they judge.                                                                                                                                                                                                                                                                                                                                                                                                |
| `ur/engine`    | The `ur` program: streaming chat completions, shell command execution, and JSONL conversation persistence.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `openrouter`   | The OpenRouter API key's source: a Keychain item, or a key in memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `pairing`      | The [pairing](protocol.md#pairing) of clients on other devices: making the certificate and secret, keeping them in the pairing file, the TLS configuration of the remote port, the pairing code, and the proofs.                                                                                                                                                                                                                                                                                                                                                    |
| `fake`         | In-process echo harness used by tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Sessions

### State ownership and locking

Session state is split strictly between `Server.mu` and per-session goroutines.
Each connection handles incoming requests on separate goroutines, and each
connection writes through its own queue.

| Owner             | Owns                                                                                                                                                                                                           | Access rule                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Server.mu`       | Workspace and session membership, untaken reports, archived and pinned flags, each session's published state, each session's phase in `session.life` (written only by the session's owner), and shutdown flag. | Membership and archive changes and `workspace/list` queue messages under this lock so every connection sees one order. Never held while launching a harness, running git, or handing input to an agent, and held while posting to a session only for a new top-level session's first operation, which its just-started goroutine takes. `Server.connsMu`, which guards the connection set, is taken after it. |
| `Server.connsMu`  | The open connections and the pairing in force.                                                                                                                                                                 | A remote client's proof is checked and its connection added, and `remote/unpair` replaces the pairing and closes the remote clients' connections, under this lock, so no connection outlives the pairing that admitted it.                                                                                                                                                                                    |
| Session goroutine | Settings, resume token, history, the read position and latest finished turn, and, in `session.life`, the running agent, its park timer, and `retired`.                                                         | Every request reading or changing this state (including archive) posts an operation here. Responses are queued from here—at once, on the finishing event for Claude config changes, or after all members stop for archive—so each response lands strictly after updates it reflects and before updates it does not.                                                                                           |
| `worktreeGit`     | Ox's git commands on a session's worktree: each creation's checkout after its `rev-parse` calls, each discard, each check, each branch read, each removal, and each restore.                                   | Held for the git commands and file copies of one creation, discard, check, removal, or restore, so two `git worktree add`s in one repository never run at once. Process-wide, across repositories. Never held with `Server.mu`.                                                                                                                                                                               |
| Unarchive         | Archived flags (under `Server.mu`).                                                                                                                                                                            | Posts to the target's goroutine, so it waits for an archive of the target in progress, then looks up the session, refuses a child with an archived parent, sets the flags across the family, and queues the response in one critical section.                                                                                                                                                                 |
| Pin and Unpin     | Pinned flags (under `Server.mu`).                                                                                                                                                                              | Look up the session, refuse a child, set the flag, and queue the response in one critical section without posting to a goroutine.                                                                                                                                                                                                                                                                             |

Synchronous waits between session goroutines flow in one direction only, so
cycles cannot happen:

```mermaid
flowchart TD
  ancestor["Ancestor session goroutine"]
  descendant["Descendant session goroutine"]
  helper["Spawned goroutine"]

  ancestor -- "Synchronous post (archive hold)" --> descendant
  descendant -- "Async ping (state change, park, send_message)" --> helper
  helper -- "Post delivery / operation" --> ancestor
```

- Every chain of synchronous waits ends at a leaf.
- A descendant reaches an ancestor only through a goroutine of its own.

### Lifecycle, persistence, and parking

The [protocol](protocol.md#workspaces-and-sessions) states the session
lifecycle. Its owners:

- **Startup:** `oxd` loads stored workspaces and sessions, all parked.
- **Phase:** `session.life`, in `server/lifecycle.go`, holds where a session is
  between creation and its end: `phaseParked`, `phaseRunning` with the agent and
  its park timer, `phaseDeleting`, or `phaseEnded`. A session is built parked,
  and every later read or change of `life` is a method in that file.
  `enterLocked` is the one writer of the phase, under `Server.mu`, and at the
  end of a delete re-checks report delivery for the session and the session it
  reports to. The session's owner, its builder until its goroutine starts, reads
  the phase without the lock; any other goroutine holds `Server.mu` and reads
  only which phase it is.
- **Pending settings:** The session goroutine owns the user's pending model and
  effort choice and the input held behind it. A parked session has neither.
- **Resume tokens:** The session goroutine holds the harness's conversation
  token, saves it on `OnResumable`, and passes it on later starts.
- **Persistence order:** Workspace and session membership changes are stored
  before they are applied in memory. Each conversation event is stored as it
  arrives, and its row's ID is its history position.
- **Read positions:** A session's read position is stored in `reads`, moves only
  forward, and goes with the session. Its latest finished turn is the position
  of its latest non-quiet `result` or `exited`, loaded from history at startup.
  The session goroutine owns the current turn's notify flag. A user prompt taken
  into the turn or a `notify_user` call sets it. A successful result without the
  flag is recorded as `quiet`. A result, exit, park, or the harness reporting
  idle to its tracker clears the flag, even while queued input keeps the
  published state running. A session is unread when it reports to no other
  session and that turn is past its read position. `session.unreadLocked` is the
  one place that decides it, and every change to either position announces the
  change in the critical section that made it. A database from before read
  positions starts each session read.
- **Command resolution:** `Server.checkPrompt` classifies actual user prompts
  before creation or delivery, using the built-in command catalog served by
  `harness/list` and the same installed skill scan as `skill/list`. A skill
  invocation keeps its original text for history and supplies the model with the
  absolute source file and directory, the body without frontmatter, and
  arguments substituted for `$ARGUMENTS` or appended to the body. A built-in
  becomes a typed command rather than text for each harness to parse. Messages
  and reports between sessions do not go through this classification.
- **Input acceptance:** The agent owns every untaken input (user prompts and
  messages) with its ID, text, and attribution until taken or dropped. The
  session hands inputs to the agent as they arrive, starting a parked session
  first.
- **Inter-session reads and messages:** `send_message` checks under `Server.mu`
  that the recipient is the caller's child, the rule `childOfLocked` also
  decides for `archive_session` and `unarchive_session`, then posts to the
  recipient's goroutine, `list_sessions` captures each entry on its owning
  goroutine, and `read_session` reads the target's snapshot and history on its
  goroutine. A session whose agent drops a message posts the drop notice to the
  sender's goroutine from a new goroutine, so it never waits on the sender.
- **Parking:** The session arms its park timer whenever the agent is `Parkable`
  and stops it when it ceases to be `Parkable`. Firing the timer stops the agent
  at once while its process exits in the background.

### Archiving

1. Archive runs on the target session's goroutine and walks descendants
   breadth-first.
2. `holdFamily`, in `server/hold.go`, posts a hold operation to each descendant
   (ancestor before children, so no new children can be created on a held
   parent). Each member reports whether it is parked or its agent is idle with
   no input held, which the harness answers from its own state, counting a
   configuration in progress as busy, then waits.
3. If every member is free and, without `discard_changes`, a top-level session's
   worktree holds no work its removal would lose, `markArchived` stores and sets
   the archived flags under `Server.mu`. The hold's `apply` has each member stop
   its agent and hand back a copy of its `retired`. Otherwise it releases them
   unchanged.
4. For a top-level worktree session, `removeArchivedWorktree` waits on every
   `Reaped` channel in the family's `retired`, then removes the worktree with
   the same checks, which `discard_changes` skips. The family stays held until
   removal ends, so no member starts in the folder while it is removed and file
   reads following an archive announcement see the result of removal.
5. Archive replies once every member has stopped and any removal has ended.
6. Two concurrent archives in the same family cannot deadlock because holds
   travel strictly from ancestor to descendant.

`session.start` owns the start checks shared by prompts and messages, and is the
one place that refuses to start an archived session.

### Child sessions and reports

A child session holds an immutable `child` value (parent, name, title) stored in
the same transaction as its session row.

**Creation flow (`create_session`):**

1. Validate arguments on the call goroutine, then post to the parent's goroutine
   to resolve inherited settings.
2. Under `Server.mu`, check name uniqueness, archive state, and depth.
3. Without the lock, store the child row and launch its harness.
4. Hand the child's agent its first message.
5. Under `Server.mu`, abort if `oxd` is shutting down; otherwise publish the
   child into membership.
6. Start the child's goroutine (requests posted to the child wait until then).

Any failure before publication stops the agent and deletes the row. Only a
member session's updates are broadcast, so a client first hears of a child in
`session/created`, which carries its state with its first message.

A session belongs to its builder until its goroutine starts. Because children
are created only on the parent's goroutine, none can appear during destroy.

**Started sessions (`create_top_level_session`):** The call goroutine posts once
to the caller's goroutine to check the caller and resolve the settings, then
creates the session through `createTopLevel`, which stores and publishes it at
admission and posts its first message to it, as `session/create` posts the first
prompt. Nothing records the session that started it.

**Turn reports:** A child session reports to its parent, which
`session.reportsTo` derives from its `child`; a top-level session reports to
none. Its untaken reports are guarded by `Server.mu` beside its published state.
Every writer of a fact that decides delivery calls `familyChangedLocked` in the
same critical section, which posts a delivery to the recipient when
`readyLocked` holds. The delivery runs on the recipient's goroutine, checks
`readyLocked` again and takes the reports in one critical section, and hands
them to the agent after releasing the lock. The
[protocol](protocol.md#session-reports) states what a report holds and when it
is delivered.

### Worktrees

A top-level session created with `worktree` stores its worktree root in a
`worktrees` row written with its session row and fixed at creation. Ownership
comes from that row, so changing the configured worktrees directory leaves
existing worktrees owned. Branch, `HEAD`, cleanliness, and registration are read
live via `server/worktree.go`.

**Creation:** `Server.createTopLevel` checks the repository outside `Server.mu`.
Under that lock it admits, stores, replies, publishes, starts the session's
goroutine, and posts the first input. The session's start makes the worktree
under `worktreeGit`. The file methods start on the session's goroutine, so they
cannot run ahead of the first operation, and refuse while the deletion goroutine
may remove the directory (see the
[file methods](protocol.md#sessionlist_folder)). `session/list_folder` and
`session/read_file` read the directory there; `session/list_changes` reads the
session's directory there and runs git on a goroutine of its own, which replies,
since the reply reports files and no session state. `Close` sets the shutdown
flag under `Server.mu` and waits for sessions.

**Worktree branch:** Before an archive removes a top-level session's folder, it
reads the branch the worktree is on and, when that differs from the one stored,
stores it in a `worktree_branches` row, which cascades with the session row, and
sets `session.worktreeBranch` under `Server.mu`. A failure to store it leaves
the folder in place and is the archive's reply. Any family member's start reads
the field under `Server.mu`; the archive holds the top-level goroutine and every
member is archived meanwhile, so no start reads it while it changes.

**Ownership:** `Server.worktreeOwnerLocked` maps a physical path to its owning
worktree session, which `workspace/create` and `create_session` consult.

**Restore on start:** A session whose directory is within its top-level
session's worktree, read under `Server.mu` with `topLocked`, calls
`ensureWorktree` on every start. Under `worktreeGit`, a present folder is used
as is; a missing one is made at the same path, clearing a stale registration
first and copying the `.worktreeinclude` files. Its branch is the one the stale
registration records, or else the session's `worktreeBranch`, or else the `ox/`
branch named for the worktree. When that branch is missing, a new `ox/` branch
is made from the workspace's `HEAD`, which is the case a new session's first
start takes. `directory` and `worktree` stay fixed. A parent and child starting
together are serialized by `worktreeGit`, and the second finds the folder
present.

**Deletion and process reaping:**

```mermaid
flowchart LR
  destroy["Hold family on target's goroutine"]
  check["Check worktree for unsaved work"]
  refused["Release family unchanged, reply refusal"]
  stop["Each member enters phaseDeleting and stops its agent"]
  wait["Wait off the session goroutines for all family processes to exit"]
  gitrm["Remove git worktree"]
  done["Post outcome back to session goroutine"]
  ok["Deepest first: each owner deletes its row, unpublishes, enters phaseEnded"]
  fail["Park every member, release held reports, reply error"]

  destroy --> check --> stop --> wait --> gitrm --> done
  check -- "unsaved work" --> refused
  done -- "success" --> ok
  done -- "error" --> fail
```

`Agent.Reaped` closes once every process the agent started has exited and been
reaped. Every agent a session's goroutine drops passes through `session.retire`,
which appends its `Reaped` channel to `session.life`'s `retired` and prunes
closed ones.

## Agents

An `Agent` runs one harness instance. `Start` returns immediately in a starting
state and fails only if the harness cannot launch; later startup failures end
the agent with a reason. Claude and Pi have a one-minute initialization limit.
`Stop` ends the agent at once.

- **Event loop:** The session goroutine drives the agent by calling its methods
  and passing each event from `Events` to `Handle`. The agent publishes updates
  via `OnUpdate` during those calls, reports asynchronous errors (such as a
  failed write) via `OnError` (logged with the session ID), and reports adopted
  settings changes via `OnConfigured` separately from `Configure` replies. See
  the [update contract](protocol.md#session-updates).
- **Input and state tracking (`agent.Tracker`):** `Send` queues an input (with
  its session-assigned ID, text, and attribution) behind untaken inputs. The
  harness decides when each input is written, taken, or dropped, recording each
  transition and its reported execution state in `agent.Tracker`. The tracker
  publishes input lifecycle updates and derives the published state: an idle
  harness publishes `running` while any input is untaken, `background` while
  background tasks run, and its own reported state otherwise. `Snapshot` reads
  both from the tracker. The `prompt_cancelled` updates of an interrupt's drops
  are marked `Interrupted`, which only the server reads to word the drop notice;
  an ended agent's are not. `Tracker.End` returns the ended agent's `exited`
  update, naming the turn the end cut short, or else the latest untaken input.
- **Approvals (`agent.Approvals`):** Each harness keeps its calls waiting on the
  user, and those waiting on a decision model, in `agent.Approvals`, which
  publishes their updates through the tracker. A call is judging or pending,
  never both. `Ask` reports `requires_action` and publishes the approval.
  `Judge` runs the model on its own goroutine, which delivers `agent.Judged`
  through `Events`; the harness passes it back, and the call is allowed through
  the harness's callback or asked about. `Answer` writes the user's answer
  through the harness and publishes `approval_answered`. `Cancel` and `Withdraw`
  cancel judgments, whose late answers are dropped, and publish
  `approval_cancelled` for pending approvals.
- **MCP server:** Each harness receives Ox's MCP server for its session—its
  name, the `ox-mcp` binary beside `oxd`, environment naming the socket and
  session, the instructions on working with the other sessions, which each
  harness adds to its model's instructions, and `Approved`, the tools allowed
  without an approval prompt: every tool in the server's table without `asks`.
  The name, the instructions, and the table live in `internal/server/mcp.go`;
  Claude and Pi name each tool with `MCPServer.ToolPrefix`. Every harness asks
  the user about an Ox tool missing from `Approved`, in Manual and Auto: Claude
  passes `Approved` to `--allowedTools` and asks about any other Ox tool that
  reaches `can_use_tool`, Pi asks about any Ox tool missing from it, and Ur
  reads it from `-mcp` and asks before calling any other.

### The Claude agent

The Claude agent runs an explicit phase state machine alongside `agent.Tracker`
(which holds Claude's last reported execution state and background task count):

```mermaid
stateDiagram-v2
  [*] --> starting
  starting --> available: initialize response
  available --> prompting: send input
  available --> configuring: configure
  prompting --> available: idle with no untaken input
  configuring --> available: last ack / refusal / write error
  configuring --> timedOut: control request timeout
  starting --> startTimedOut: startup limit
  starting --> exited: refusal / exit / Stop
  startTimedOut --> exited: process exits / Stop
  available --> exited: exit / Stop
  prompting --> exited: exit / Stop
  configuring --> exited: exit / Stop
  timedOut --> exited: process exits
```

| Phase           | Meaning                                                                                                                                                                 | Leaves on                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `starting`      | Claude has not answered `initialize`. Holds Claude's last failure output; inputs sent meanwhile wait unwritten.                                                         | `initialize` response, refusal, startup limit, process exit, or `Stop`. |
| `startTimedOut` | Claude did not answer `initialize` in time and Ox asked the process to exit; the exit ends the start with its stderr tail.                                              | Process exits or `Stop`.                                                |
| `available`     | Ready for a prompt or configuration, with no input untaken.                                                                                                             | Prompt or configuration starts.                                         |
| `prompting`     | Client prompts hold the agent. The first untaken input, if any, has been written; `command_lifecycle started` or `cancelled` takes or drops it and the next is written. | Claude reports `idle` with no input untaken.                            |
| `configuring`   | Control requests are in flight, one at a time; inputs sent meanwhile wait unwritten.                                                                                    | Last acknowledgement, refusal, write failure, or timeout.               |
| `timedOut`      | A control request went unanswered and Ox asked the process to exit.                                                                                                     | Process exits.                                                          |
| `exited`        | The agent has ended (any transition here drops all untaken inputs).                                                                                                     | —                                                                       |

- **Launch and resume:** Ox assigns a fresh UUID for a new Claude conversation,
  tracks the conversation ID Claude reports, and calls `OnResumable` once a
  changed ID is known to be resumable (see
  [transcript timing](harnesses/claude-code.md#session-ids)). Every launch
  registers `ox-mcp` as `ox` and pre-approves its tools (see
  [launch flags](harnesses/claude-code.md#persistent-session)). At daemon
  startup `claude.WritePlugin` writes a plugin manifest and a symlink to the
  user's [skills directory](../configuration.md), which each Claude process
  loads for model discovery. Explicit user invocations reach Claude already
  expanded; only the two built-in commands use native Claude slash commands,
  with Claude's existing command lifecycle and resume-token handling.
- **Output reader:** One stdout reader runs from spawn to exit, draining the
  pipe into an independent delivery queue. Each JSON line and each other
  nonblank line (as plain text) is delivered before the exit event (which
  carries the stderr tail), unaffected by inherited-descriptor cutoffs. Output
  after the agent ends is discarded. The output queue, startup limit, and
  control-request timers all deliver through `Events`, and the session publishes
  updates in handling order.
- **Writing inputs and configuring:** The agent writes only the first untaken
  input—immediately in `available`, or in `prompting` when nothing is untaken;
  otherwise it waits until `initialize` completes, a configuration ends, or
  Claude takes or drops the written input. Taking a `Configure` request requires
  both `available` and a published state of `idle` or `background`.
- **Interrupts:** Drops every unwritten input. In `starting`, `available`,
  `prompting`, or `configuring` when published state is neither `idle` nor
  `background`, it sends an interrupt to Claude and drops the written untaken
  input. In `startTimedOut` or `timedOut`, it sends nothing. The interrupt's
  reply waits until Claude reports `idle`, Claude takes an input other than the
  one written when the interrupt was sent, or the agent ends.
- **Permissions:** The agent applies Ox's
  [permission mode](protocol.md#approval-lifecycle) to each `can_use_tool`
  request with `autocheck.Route`, `Bash` and `Monitor` being shell calls and a
  request that requires user interaction a question. A command it judges goes to
  `agent.Approvals`, whose goroutine reads the session's instruction files and
  asks the decision model with the recent messages and actions `Options.Recent`
  reads from the history. `control_cancel_request`, `idle`, and the agent's end
  withdraw a judgment or approval. Claude reports `requires_action` before every
  request, so the agent ignores it and reports `requires_action` itself when it
  publishes an approval. A permission mode change needs no control request. The
  agent acknowledges hook callbacks and rejects other control request subtypes.
- **Parking:** `Parkable` is derived from phase, state, pending approvals and
  judgments, and
  [Claude's reports of background work](harnesses/claude-code.md#8-background-work-and-schedules).
  `CronCreate` or `ScheduleWakeup` calls set `mayHaveSchedules`, as does a
  resume when `Options.Called` reports that the history records a `CronCreate`
  call; a Stop hook carrying a schedule list settles it.

### The Ur agent

`oxd` owns the OpenRouter API key, in one source: by default `oxd` keeps it in a
Keychain item, service `com.kkestell.ox` and account `openrouter`, whose access
list trusts the `oxd` that created it; with `-openrouter-key-env`, as `make
run-dev` runs it, `oxd` keeps it in memory, taken from `OPENROUTER_API_KEY` at
startup. `oxd` unsets that variable either way. At each `ur` start, and for each
`ur -ask`, `oxd` reads the key from its source and writes it into a pipe whose
read end is `ur`'s fd 3, which `ur` reads to its end before anything else, so
the key is in no process's environment. Claude and Pi's judging goroutines read
the key from the same source for each command they judge.

`oxd` starts one `ur` process per running Ur session, in the session's
directory, with the session's settings as flags, and drives it with one JSON
object per line each way ([`internal/ur/wire`](../../internal/ur/wire/wire.go)):
`oxd` writes inputs, approval answers, interrupts, and settings, and `ur`
reports each input it takes or drops, its state, transcript updates with a
`tool_result`'s images beside the update, its resume token, each interrupt it
has carried out, and each `configure` it has applied.

The `ur` process:

- Streams each turn from OpenRouter chat completions with an ephemeral system
  message, never written to the conversation file.
- Starts the forwarder `oxd` names and offers the tools its `tools/list` returns
  beside `shell` and `view_image`, matching each Ox tool's answer by request ID.
- Validates each shell call's arguments once, so the transcript, approval card,
  and executed command share one value, and runs it inside its own process
  group.
- Decides each shell call and Ox tool call with `autocheck.Route`. A judged call
  is the turn's `judging` step while a goroutine on the turn's context asks the
  decision model at `-decisions` with the workspace's `AGENTS.md` and the
  conversation's recent messages and actions; the call then runs or asks. An
  interrupt or stop cancels the turn's context, and the loop drops the answer of
  an ended turn.
- Owns the JSONL conversation file named by its resume token, reconstructing an
  interrupted call's outcome when resuming. Typed context commands run at turn
  boundaries in input order: clear persists an empty conversation under a new
  token before reporting it; compact reports an error without changing context.
  Neither calls OpenRouter.
- Stops when its stdin ends, on `SIGTERM`, which `children.KillAll` also sends,
  or when the forwarder exits: it ends the turn, kills its commands' process
  groups, closes the forwarder's stdin, and exits once they are reaped and the
  forwarder has exited. It ignores `SIGINT`.

The adapter in `internal/ur` keeps the inputs written and not yet reported taken
or dropped, the pending approvals, the running turn's input, and the interrupts
written and not yet carried out. It is the one place that tags and times Ur's
updates. It reports `Parkable` when idle, and ends the agent when `ur` exits,
reports the conversation lost, or breaks the protocol.

### The Pi agent

`oxd` starts one `pi --mode rpc` process per running Pi session, in the
session's directory, with the model, thinking level, Ox's instructions, Ox's
extension, and the session file to resume as flags, and drives it over
[Pi's RPC protocol](harnesses/pi.md). At each persistent start, the system
prompt includes the names, descriptions, and absolute paths of model-visible
installed Ox skills, identifying them as the source for Ox workflows. It does
not load the skill bodies or explicit-only skills into that prompt, and does not
alter Pi's own resource discovery.

`oxd` writes Ox's extension, embedded from
[`internal/pi/ox.js`](../../internal/pi/ox.js), at startup when the
configuration offers Pi, replacing it by a rename. The extension registers Ox's
MCP server from `OX_PI_MCP`, under the server's `name` there, removes the
variable from the environment Pi's tools inherit, and forwards every tool call
to `oxd` as an input dialog titled `ox:tool_call`, replacing a call's input with
an allow's `updatedInput`. It also registers `AskUserQuestion`, whose result
reports the answers an allow's `updatedInput` carries. It decides nothing:
`internal/pi/approval.go` routes each call with `autocheck.Route`, `bash` being
a shell call and `AskUserQuestion` a question. A judged command goes to
`agent.Approvals`, whose goroutine reads the instruction files Pi loads and asks
the decision model. Every other dialog, from the user's own extensions, is
declined at once.

The agent's phase is one value:

| Phase          | Meaning                                                                                                                                              | Leaves on                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `starting`     | Pi has not answered `get_state`; inputs sent meanwhile wait unwritten. Past the startup limit, Ox has asked Pi to exit, and the exit ends the start. | `get_state` matches, mismatch, exit, `Stop`.             |
| `ready`        | Inputs are written, one `prompt` outstanding at a time.                                                                                              | Configuration, context command, interrupt, exit, `Stop`. |
| `commanding`   | A built-in context command is in progress; later inputs wait unwritten, and any interrupt waits for the operation to settle.                         | Command completes, exit, `Stop`.                         |
| `configuring`  | `set_model`, `set_thinking_level`, and `get_state` run in turn; inputs wait unwritten.                                                               | `get_state` read back, exit, `Stop`.                     |
| `interrupting` | Waiting for the outstanding `prompt`'s answer, then for `abort`'s; inputs wait unwritten, and dialogs are cancelled.                                 | `abort` answered, exit, `Stop`.                          |
| `exited`       | The agent has ended and dropped every untaken input.                                                                                                 | —                                                        |

- **Inputs:** Each ordinary input is written as a `prompt` that steers, once Pi
  has answered the one before and is not compacting. `sent` counts the inputs
  written and not yet taken; Pi's next user message takes the oldest. Built-in
  commands hold later inputs until the preceding run settles and the command
  completes, using `new_session` for clear and `compact` for compaction.
- **Interrupts:** Drop every unwritten input. While Pi runs or holds inputs, the
  agent waits for the outstanding `prompt`'s answer, cancels every open dialog,
  since Pi answers `abort` only once none is open, writes `clear_queue` and
  `abort`, and on `abort`'s answer drops the inputs Pi held.
- **Resume:** The resume token is Pi's session file, reported at the first
  completed non-system message after a new session or fork starts. A successful
  clear invalidates the prior token before reading the new session file from
  `get_state`; Ox rechecks the model and thinking level and publishes the new
  token when it is resumable. `resumeFlag` chooses `--fork` when the recorded
  directory differs from the run directory; see
  [Pi's resume behavior](harnesses/pi.md#resume).
- **Startup check:** `pi.Harness.CheckEfforts` reads Pi's catalog once, and
  `cmd/oxd` applies the [configuration checks](../configuration.md) through
  `config.Withhold`.

### The Fake agent

`internal/fake` implements the same `Agent` interface in process for server
tests and for `oxd -fake`; its [test prompts](../../internal/fake/fake.go) drive
approvals, background work, running turns, reasoning, usage and context reports,
image results, and deterministic streams: `stream` streams a long reply line by
line, and `play` publishes the updates in a JSON Lines file at a set pace.

## Web relay

`cmd/ox/web` holds the web client's TypeScript, which Vite builds into
`cmd/ox/web/dist`; `ox` embeds that build.

`ox` serves the client on [`web_address`](../configuration.md) (or
`-web-address`), a loopback address, and on `tailscale_ip`:`tailscale_port` when
both are set. It prints each address it serves on. It has no authentication:
whoever reaches a listener drives `oxd`, so it listens on nothing but this
machine and the tailnet. The pairing-code and unpair RPCs are local
administrative operations: only a loopback peer may call them through the relay.

| Route                                 | Purpose                                                                                                                                                                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /events`                         | Opens an `oxd` socket connection for the page, sends its ID as a `connection` event, and relays each line from `oxd` as a Server-Sent Event.                                                                                                   |
| `POST /rpc?connection=`               | Writes a JSON-RPC request to that page's connection; its reply arrives on `/events`. Returns `503` when the connection is gone. The body is capped at 24 MiB, room for base64 images under [`session/send`](protocol.md#sessionsend)'s limits. |
| `GET /images/{session_id}/{image_id}` | Fetches a thumbnail with [`session/image`](protocol.md#sessionimage) on a connection of its own, keeping thumbnail reads off the page's `/events` stream.                                                                                      |

`ox` answers only a `Host` of `localhost`, `127.0.0.1`, `[::1]`, the web
address's host, or `tailscale_ip`, refuses a cross-origin `POST`, and forbids
framing, so a page on another origin cannot reach `oxd` through DNS rebinding or
clickjacking.

## Web client

The web client is a React app in `cmd/ox/web/src`. It reaches `oxd` only through
the [relay](#web-relay): one event stream, `GET /events`, carries every line
from `oxd`, and each call is a `POST /rpc` whose reply arrives on that stream.

| Module                                                                                                                                                    | Owns                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.tsx`                                                                                                                                                | Connecting the page and rendering the app.                                                                                                                                                                                                                                                                                                                                                                                         |
| `calls.ts`                                                                                                                                                | Every call to `oxd`: loading the listing, catalog, and selected session on each connection, loading the session when the selection changes, sending session actions, renaming sessions, archiving after asking when a session's worktree holds work, adding and removing workspaces, and marking the selected session read. A disconnected load is dropped because the next connection asks again; a failed action shows an alert. |
| `connection.ts`                                                                                                                                           | The event stream's lifecycle, the link (`connecting`, `connected`, `reconnecting`, `lost`, or `unreachable`), the calls awaiting replies, and the batches of `oxd`'s lines, each ending at a response, as [Connection](#connection) describes.                                                                                                                                                                                     |
| `scheduler.ts`                                                                                                                                            | When the next batch applies: on the next animation frame while the page is visible, and after 50 ms while it is hidden.                                                                                                                                                                                                                                                                                                            |
| `protocol.ts`                                                                                                                                             | The types of the `oxd` methods and notifications the client uses.                                                                                                                                                                                                                                                                                                                                                                  |
| `store.ts`                                                                                                                                                | The client's `State` and `useOx`, as [State](#state) describes.                                                                                                                                                                                                                                                                                                                                                                    |
| `route.ts`, `navigation.ts`                                                                                                                               | The route, its hash form, depth, and parent; the page's history, with `select`, `open`, `back`, and `useRoute`, as [Navigation](#navigation) describes.                                                                                                                                                                                                                                                                            |
| `attention.ts`                                                                                                                                            | Whether the page is visible with its window focused, visible behind another window, or hidden.                                                                                                                                                                                                                                                                                                                                     |
| `notices.ts`                                                                                                                                              | Which notices a batch posts while the page is hidden, when each is withdrawn, and showing them as the browser's notifications.                                                                                                                                                                                                                                                                                                     |
| `layout.ts`                                                                                                                                               | Which layout the viewport's width calls for, and the insets of the area the visual viewport shows.                                                                                                                                                                                                                                                                                                                                 |
| `App.tsx`                                                                                                                                                 | Choosing the layout and what the detail shows: the session, "No Session Selected", "Can’t Load Session", or "Can’t Connect to oxd".                                                                                                                                                                                                                                                                                                |
| `files.ts`, `FileTree.tsx`                                                                                                                                | Folder ordering, Git projection and expanded folder readings; the tree shared by both layouts.                                                                                                                                                                                                                                                                                                                                     |
| `DesktopLayout.tsx`, `columns.ts`, `useColumnWidth.ts`                                                                                                    | The desktop's sidebar, detail, and inspector, and the columns' widths and resizing.                                                                                                                                                                                                                                                                                                                                                |
| `PhoneLayout.tsx`                                                                                                                                         | The phone's stack of levels.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sidebar.ts`                                                                                                                                              | The workspace groups and session rows each section lists, their order and depth, which groups are collapsed, which families are open, each workspace's menu, and each session's menu, mark, title emphasis, and age.                                                                                                                                                                                                               |
| `menu.ts`                                                                                                                                                 | A menu's right-click and long-press trigger and its position in the viewport.                                                                                                                                                                                                                                                                                                                                                      |
| `clock.ts`                                                                                                                                                | The minute clock that row ages read.                                                                                                                                                                                                                                                                                                                                                                                               |
| `Sidebar.tsx`                                                                                                                                             | The section control and the grouped session list.                                                                                                                                                                                                                                                                                                                                                                                  |
| `Button.tsx`, `Row.tsx`, `SegmentedControl.tsx`, `EmptyState.tsx`, `ConnectionNotice.tsx`, `ResizeHandle.tsx`, `Menu.tsx`, `Dialog.tsx`, `Disclosure.tsx` | The shared components: buttons, selectable rows that can open and close the rows beneath them, with a title that fades when cut short, can be bold or shimmer, and a trailing mark, a segmented radio control, an empty or failed detail, the link's notice, a column's resize handle, menus, alerts, confirmations, prompts, and controlled row disclosures.                                                                      |
| `tokens.css`, `base.css`                                                                                                                                  | The design values and the element rules every page shares, as [Styling](#styling) describes.                                                                                                                                                                                                                                                                                                                                       |

Across components:

- `calls.ts` is the one caller of `oxd`.
- `App` alone reads the route and layout and selects the shell's state.
  `SessionDetail` reads the selected session's composer state and listing;
  `Transcript` independently reads its projection. Presentation components take
  props and render.
- Each fact has one owner:

| Owner           | Owns                                                                                                                                            | Access                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `connection.ts` | The stream, its link, the pending calls, and the lines not yet applied.                                                                         | Reports the link and each batch to the store.                                      |
| The store       | The link, the listing, the catalog, the selected session's load, the open dialog, and the sidebar's section, collapse state, and open families. | Replaced on each change, and changed only through its methods and applied batches. |
| `navigation.ts` | The route, held in the URL's hash.                                                                                                              | The one writer of the page's history.                                              |
| `notices.ts`    | The notices shown and not yet withdrawn.                                                                                                        | Posted from each batch and withdrawn on each store change.                         |
| `DesktopLayout` | The column widths, and whether the sidebar and inspector show.                                                                                  | React state, reset each time it mounts.                                            |
| `Sidebar`       | The open session or workspace menu.                                                                                                             | React state, reset each time it mounts.                                            |

### Connection

`connection.ts` owns the event stream's lifecycle and is its one source of
retries. When the stream errors, the client closes it, so the browser never
reopens it, fails its pending calls, and drops the lines it has not applied. A
dropped stream reopens a second later, again each second for up to 30 seconds
down, then stops and offers a reload. A first connection that fails stops at
once, and the client shows "Can’t Connect to oxd" with a reload. Returning to a
hidden page replaces its stream, since a page iOS suspended can hold a stream
that looks open but is dead; the new stream's `connection` event reloads what
shows. The link's state is reported to the store, and a link change only adds or
removes the connection notice, leaving the rendered tree mounted, so every
level's scroll and state survive a reconnect.

The connection queues `oxd`'s lines and applies them once per animation frame
while the page is visible, and after 50 ms while it is hidden, as one batch that
notifies the store's subscribers once. Applying each line on its own spends
twice the main thread on a fast stream, which the iPhone cannot spare. A batch
ends at a response, and the lines after it wait for the next frame or
hidden-page timer, so the response's callbacks see every update `oxd` sent
before it and none after, as the snapshot rules of
[`workspace/list`](protocol.md#workspacelist) and
[`session/get`](protocol.md#sessionget) require.

### State

One store module owns everything components show except the route, which the URL
holds, as [Navigation](#navigation) describes. Its state is immutable, replaced
on each change, with unchanged parts kept by reference. It holds the selected
session's `session/get` request and accepts only that request's reply, even when
the reader leaves a session and returns to it. The layout's own state, which
layout applies, the column widths, and whether the sidebar and inspector show,
stays out of the store, as [Layout](#layout) describes. Components read the
store through `useOx(select)`, built on React's `useSyncExternalStore`. A
selector returns a value held in the state or a primitive, never a new object,
so a component re-renders only when what it reads changes. The store is a module
singleton with no state library and no React context, since context re-renders
every consumer and selectors over `useSyncExternalStore` are all a library would
add.

`App` subscribes to the shell's state, including a matching failed session load,
not the transcript itself. The detail is keyed by session ID and contains the
memoized transcript and the composer as column siblings. Replacing the growing
projection renders the transcript without rendering the shell or composer;
editing the composer does not render the transcript.

The store holds one file tree, independently of the transcript snapshot, while
Files is open for a session. `calls.ts` reads its Git changes, root and expanded
folders on opening, connection, and a batch containing that session's tool
result, turn result, exit, archive or unarchive. A refresh keeps the previous
reading until the new one settles. Each resource coalesces invalidations during
its read into one trailing read. Losing a folder, closing Files, changing
session or replacing the connection invalidates obsolete replies. Only entries
from a listed folder can be expanded; Git colors those entries but never adds
rows of its own.

The store holds one preview read keyed to the selected file or transcript image
route, independent of the tree's demand. It reads on selection and connection;
filesystem previews also refresh on the tree's invalidations, coalescing them
into one trailing read. A refresh retains the old content until settlement. Only
the exact outstanding reading may settle, even when the same route is selected
again or the connection is replaced. Leaving the preview clears it. `FileViewer`
alone subscribes to the matching reading, displays raster images or literal
source, and shares the transcript's syntax highlighting and colors. Read and
image decode failures belong to the viewer.

The open Settings dialog holds only the OpenRouter key's presence and its read
or mutation state. `calls.ts` reads presence on opening Settings and on
replacing the connection while it is open. A save or removal settles only its
owning reading, never replaying on reconnect. The daemon owns the key; the
password input's local draft exists only while the empty-key entry is mounted,
and goes to the daemon only in `openrouter/set`.

The store keeps the listing in `workspace/list`'s shape. Session notifications
that change what the sidebar shows replace only the affected session, its
workspace, and the listing. Unrelated updates and repeated values keep the state
itself. Replacing the listing on reconnect or switching layouts preserves the
sidebar's section, collapsed groups, and open families. When a listing change
removes the selected session, the client clears the route and unloads the
transcript; absence from the first listing does not clear a linked session.

### Composer

The store owns unsent prompts and one in-flight send, interrupt, or configure
request per existing session. `calls.ts` takes the prompt through the store
before issuing a send, and settles the request on its originating session. A
refusal restores the sent text and images before subsequent edits and displays
its error above the editor. Acceptance, queuing and execution come only from
`oxd`. The page persists only the unsent prompt projection, as
[Files and storage](../storage.md#browser-storage) describes. A started local
send invokes the transcript's jump through a view-local reference in
`SessionDetail`; remote prompts do not.

The selected load separately projects applied settings, the daemon's held
model/effort pair, and its latest usage windows and context reading. These share
the transcript's snapshot/live boundary and survive a same-session refresh until
its reply arrives. Configure releases the in-flight gate on RPC settlement; the
server's held change remains visible but does not gate input. The settings
control presents catalog choices, and slash completion reads skills only at menu
activation on a capable harness, discarding obsolete replies.

The front pending approval occupies the top of the composer. Its unsent reply or
question answers and current page are view-local state keyed by session and
request, independent of the prompt draft. The store gates each local answer by
its outstanding request ID and the loaded session's readiness, independently of
the prompt send/interrupt gate. Local answer starts invoke the same jump as
local sends; remote answers and cancellations do not. The card remains until an
authoritative update or replacement snapshot removes the request.

A `#new/<id>` route names a local form and prompt in the store, not a session.
Only the selected draft probes its workspace for repository support, on open,
workspace change and reconnect. A blank editor is temporary. Creating locks that
draft until the reply; success replaces its still-selected route with the real
session and releases the local draft. The listing changes only on the server's
notification. File reads and follow-up sends belong to the editor that started
them, even across navigation.

### Transcript

The store holds only the selected session's transcript. `transcript.ts` projects
`session/get` history and batches of live `session/update` notifications into
rows and at most one growing reply or reasoning run. A tool row is appended at
invocation and replaced at that ordinal as its call changes state. The
projection indexes only unfinished calls by tool use ID; matching results remove
them, and turn boundaries stop the rest. The projection keeps pending approvals
in a separate ordered map, replaced by snapshot approvals and changed only by
arrival, answer or cancellation. Active rows derive waiting from that map's
linked tool use IDs. Unlinked requests and requests whose rows have finished
remain available to the composer; answering or cancelling does not finish the
call. Non-input rows are identified by their append ordinal, even when a turn
has no message ID or has text on both sides of a tool call. Input row keys
instead combine their message ID and their position within that input, so a
queued disclosure keeps its identity when taken. The ordered queue projects
untaken inputs after the growing tail, without inserting them into history or
splitting its runs. Acceptance adds a group, cancellation removes that input,
and uptake removes its group and appends rows from the taken update. Prompt
attachments and tool result images use the relay's `/images/` route. Reasoning
fragments join only across adjacent recorded entries of the same kind and
message ID; ephemeral notifications do not end the run. Recorded metadata ends
reasoning but not a reply. While a load is pending, the store applies sidebar
notifications but not transcript deltas: the snapshot includes every update
before its reply. A same-session refresh keeps the transcript mounted until
authoritative history replaces it, reusing equal rows at the same ordinal after
folding results and pending approvals, and replacing the queue with the
snapshot's queued inputs. The mounted transcript owns the set of open row keys,
preserving expansion through finalization and same-session refresh. Selecting a
different session starts a new set. Reasoning uses the first nonblank source
line as a summary and measures whether it fits beside the icon, without
budgeting for a chevron. Only an expanded reasoning row renders its full
Markdown document. Received messages and individual reports become rows from
their recorded attribution; their heading uses the recorded child name or label.
A successful Ox send or child creation takes its tool call's ordinal and uses
its retained message input. Tool identity comes from the catalog, and a send
recipient's label comes from the current listing, not the projection. Message
disclosure depends on source lines, not viewport width.

The session-keyed transcript view owns following. It measures the scroll region
and its naturally sized content on both scroll and resize. Its offset baseline
is the last visible measurement or the offset the browser accepted through the
view's single scroll-write path. Clamping that baseline to the current scroll
range accounts for movement a resize or content shrink forces. Any remaining
difference is a reader move, whichever callback observes it first. The end is
offset zero; offsets above it are negative. The view follows within 8 CSS pixels
of the end and otherwise shows the return button. A resize alone preserves
following. To hold a passage while away, or a header when opening a disclosure,
the view measures the distance from the leading visible row to the content's
end. A change below that row changes this distance; a prepend does not. The
phone session level uses `layout.ts`'s visual viewport insets together with its
safe area to leave the transcript and its in-flow composer above the keyboard.
Files hides the view without replacing its last visible measurement.

A tail-only batch extends the tail without copying the row array or re-rendering
the sidebar or existing rows. For replies, `markdown.ts` parses only the open
suffix, retaining complete top-level blocks for the preview. When the run ends,
the finished row renders on first use as one document, so later reference
definitions resolve earlier links. A weak cache keeps that rendering for the
row's lifetime. Markdown-it owns fence rendering and calls the synchronous
Highlight.js registry in `syntax.ts` for named, supported languages. This pays
for tokenizing a changing fence on the main thread rather than coordinating
asynchronous rendering. The preview retains only the fence results from its last
suffix pass, keyed by language and exact code, so an unchanged fence inside an
open block is not tokenized again. Closing the row discards this preview cache;
the finished-row weak cache holds only the whole rendered HTML. GitHub's light
and dark syntax colors come from CSS tokens, with the same highlighted markup in
both schemes. At ¼ CPU on an M4 in Chromium, parsing 94,398 characters took 7 ms
versus 0.014 ms for a short paragraph. Updating one of 10,000 rows for each of
256 fragments took 1.2 ms versus 0.004 ms for a batch. The row is the unit for
the [long-list policy](#long-lists), not the Markdown block; the text projection
does not implement a row window.

### Navigation

The URL's hash names the route: empty for none, `#new/<id>` for a draft,
`#<session>`, `#<session>/files`, `#<session>/files/<path>`, or
`#<session>/image/<image-id>`, each segment URI-encoded. `navigation.ts` owns
the page's history and is the route's one source; nothing else holds the
selection. Opening a session from the phone sidebar, or opening Files, a file,
or an image on the phone, pushes an entry, so a pushed entry's previous entry is
its parent. Back pops a pushed entry, and otherwise, for a level reached by a
link or a typed URL, replaces the entry with the parent. Desktop and outside
selection replace the entry. A URL change takes the page straight to the level
it names, and a URL naming another session names none of its files, so an open
file closes. Desktop file selection replaces the current entry, including when
selecting another file. Its Back button returns to chat. A linked file reveals
its ancestors as their directory listings arrive. A transcript image has chat as
its parent and opens without demanding the file tree; it replaces the desktop
detail or pushes over chat on the phone.

### Unread and notifications

The selected session is marked read while the page is visible with its window
focused, once its `session/get` has answered, so what the page shows holds the
turn. `calls.ts` sends `session/mark_read` through the listed `unread` on every
store change and every change of attention, one mark in flight per session and
position; a refused or lost mark waits for the next change.

A batch applied while the page is hidden posts a notice for each
`session/unread`, a turn, and each `approval` update, a session waiting on the
user, for a session the listing holds. A session has at most one notice of each
kind, so a later one replaces it. A notice is withdrawn on the store change that
no longer calls for it, the same rule the sidebar's Unread and Waiting marks
follow: a turn's session has nothing unread, an approval's session leaves
`requires_action`, or the session is gone. Clicking a notification brings the
page forward and selects its session. The first click or key press in the page
asks the browser once for permission to notify.

Notifications show in a desktop browser on the Mac running Ox, at `localhost` or
`127.0.0.1`. Browsers offer them only in a secure context, and the relay serves
plain HTTP over the tailnet; Safari on the iPhone offers them only to a Home
Screen app that sends them from a service worker.

### Layout

`useLayout` picks the desktop or phone layout by `matchMedia` on the
`--phone-max-width` token. `App` renders one of them and marks `<html>` with
`data-layout`, and `tokens.css` overrides the tokens whose phone value differs
under `[data-layout="phone"]`, so a shared component reads one token in either
layout. The desktop's column widths and the sidebar's and inspector's visibility
are `DesktopLayout`'s state, starting from the tokens each time it mounts, and a
resize keeps the detail at its minimum width. The phone's level is the route's
depth, with no state of its own: the sidebar, the session, its files, and a
file, or a transcript image directly above the session. It renders every level
on the route's parent chain and shows only the deepest, so a lower level keeps
its scroll and state under the ones above it, including the file tree beneath a
selected file. On desktop the Files toggle controls the inspector independently
of the selected preview. A Files or file link opens the inspector; an image link
does not. The chat remains mounted but inactive while a preview covers it.

### Sidebar

`Sidebar` derives its groups during render, memoized on the listing, section,
collapse state, and open families. Grouping 1,000 sessions in 200 open families
takes 0.1 ms in V8. Each memoized session row takes its session object, its
depth, whether its family is open, a selected flag, the minute clock's time, and
stable selection and toggle callbacks, so opening a family re-renders its row
and mounts the rows beneath it. An update to one session rebuilds the list's
elements but re-renders only the changed row when membership and order stay the
same: 0.6 ms for 1,000 sessions at ¼ CPU.

For row ages, `App` owns the minute clock and passes the time to each row:
re-rendering 1,000 rows costs 2.8 ms a minute at ¼ CPU. Title shimmer uses a CSS
animation whose start time is set to the document timeline's origin each time
the animation starts, so the titles sweep in phase without a React render.

### Menus and dialogs

A menu is a manual popover in the top layer at the point of the right-click or
long press. A press outside it, Escape, Tab, or a choice closes it; lifting the
finger after a long press does not. A dialog is a native modal `<dialog>`. The
store holds the open dialog so a failed action can show its message even after
the component that started it has unmounted. On the phone, a centered dialog
sits between `--visible-inset-top` and `--visible-inset-bottom`, which follow
`visualViewport`, so a prompt stays above the on-screen keyboard. Alerts,
confirmations and prompts use a closing form; Settings shares the modal shell
with a non-closing form, a full-width password field beneath its label, and
footer actions.

### Long lists

The sidebar and file tree render every row. An earlier isolated measurement
mounted and painted 1,000 simple memoized rows within two frames; that is not an
end-to-end budget for either list. `make profile-web` drives the unmodified
production client through the real relay and scene stand-in. Playwright opens
Chromium, and SafariDriver opens installed Safari. Shared in-page actions verify
the same content. Chromium budgets renderer main-thread CPU time over each
activation, and CPU time per fragment or scroll step over streaming and
scrolling. Safari budgets activation through two frames after commit and frame
cadence during streaming and scrolling, checked against an empty-page control.
React profiling builds remain separate diagnostics. The
[production baseline](documentation.md#production-baseline) records
whole-interaction baselines and budgets.

The mounted transcript owns its range: it starts with the newest 32 finished
rows, the live tail, and every queued input. Within one viewport height of the
start it adds 16 older rows at a time. Rows stay mounted across appends, returns
to the end, and same-session refreshes. In production Chromium on an M4 at 4×
CPU slowdown, projecting the same 2,000 mixed rows but mounting only 32 cut
median time to first transcript paint from 749 ms to 153 ms.

The scroller is a reversed flex column with one content block in normal reading
order. Its scroll origin is the bottom: mounting or resizing rows above the
reader leaves both the visible rows and the origin in place, including during
native momentum scrolling. Prepends need neither browser scroll anchoring nor a
client scroll write.

### Styling

`src/tokens.css` is the one home of design values: custom properties on `:root`,
each color a `light-dark()` pair that follows the system scheme. `src/base.css`
holds the element rules every page shares. Each component styles itself in a CSS
module beside it, such as `Button.module.css` beside `Button.tsx`, and reads
values only through `var(--…)`. The Biome plugins in `cmd/ox/web/lint/` refuse
raw colors and lengths, and literal inline styles, everywhere else.
