# Ox architecture

Ox is five programs (see [Development](../../README.md#development) for build
commands):

- **`oxd`**: the daemon. It owns workspaces, sessions, persistence, and harness
  processes, and serves the [protocol](protocol.md) to its clients.
- **`ox-mcp`**: the stdio MCP forwarder `oxd` gives each harness so it can reach
  Ox's inter-session tools.
- **`ur`**: Ox's built-in OpenRouter harness, which `oxd` runs for each running
  Ur session.
- **`ox`**: the HTTP server that embeds the web client and [relays](#web-relay)
  each browser page to `oxd`.
- **Ox.app**: the [SwiftUI client](#swiftui-client), built for Mac and iPhone.

## Runtime overview

```mermaid
flowchart LR
  app["Ox.app (Mac)"]
  phone["Ox (iPhone)"]
  browser["Web client (browser)"]
  relay["ox (web relay)"]
  oxd["oxd (daemon)"]
  db[("SQLite (ox.db)")]
  claude["Claude Code (claude -p)"]
  oxmcp["ox-mcp (stdio forwarder)"]
  ur["ur (OpenRouter + local shell)"]
  pi["Pi (pi --mode rpc)"]
  urfiles[("Ur JSONL files")]

  app -- "Unix socket (JSON-RPC 2.0)" --> oxd
  phone -- "TLS (JSON-RPC 2.0)" --> oxd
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
  oxmcp["cmd/ox-mcp"]
  oxd["cmd/oxd"]
  urcmd["cmd/ur"]
  autoeval["cmd/autoeval"]
  pairfront["cmd/pairfront"]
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
  pairfront --> pairing
  pairfront --> jsonrpc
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

| Package         | Owns                                                                                                                                                                                                                                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/ox-mcp`    | Bridging a harness's stdio MCP client to `oxd`'s socket for one session: attaching, then copying lines in both directions.                                                                                                                                                                                                                                                  |
| `cmd/ur`        | Running the `ur` program, which `oxd` starts for each running Ur session and for each one-shot Ur request.                                                                                                                                                                                                                                                                  |
| `cmd/autoeval`  | Measuring `autocheck` against Bash calls mined from Claude Code's auto-mode transcripts.                                                                                                                                                                                                                                                                                    |
| `cmd/pairfront` | Serving a stand-in `oxd`'s Unix socket to the iPhone app as `oxd` serves its iPhone port, for `scripts/hero.py`.                                                                                                                                                                                                                                                            |
| `cmd/oxd`       | Resolving socket, database, and config paths, checking configured harnesses, and holding the socket until sessions stop and every process in `children` exits. A second stop signal ends `children` and exits at once. With `-menu-bar`, it binds the socket, then shows a menu bar item on the main thread while it serves; Quit sends `oxd` SIGINT, the same stop signal. |
| `paths`         | Resolving Ox's file locations.                                                                                                                                                                                                                                                                                                                                              |
| `skills`        | Reading the user's skills directory as Claude names its skills.                                                                                                                                                                                                                                                                                                             |
| `config`        | Writing the built-in default to a missing config file, loading each harness's models and efforts, the defaults, and the titling model, and validating settings against them.                                                                                                                                                                                                |
| `server`        | Client and MCP connections, each session's goroutine and agent, method dispatch, and error codes. Each connection writes through its own queue so sessions never wait on a client.                                                                                                                                                                                          |
| `store`         | SQLite database of workspaces, sessions, `children`, `worktrees`, `worktree_branches`, `archived`, `pinned`, `titles`, `reads`, session events, and images, held exclusively through an adjacent lock file from open to close.                                                                                                                                              |
| `jsonrpc`       | Request validation and the response and notification types.                                                                                                                                                                                                                                                                                                                 |
| `agent`         | The `Agent` interface, the `Harness` of `Start`, one-shot `Ask`, and prompt and config checks, options, and shared updates, snapshots, settings, and errors. The harnesses share its kill and startup limits and lost-conversation notice; Claude and Pi share its instruction-file directory walk.                                                                         |
| `children`      | The set of child processes `oxd` waits for on shutdown and ends on a second stop signal: a harness receives SIGTERM, on which it ends its tool processes, and any other process is killed. A process joins on start and leaves once reaped; none can start after the set is killed.                                                                                         |
| `process`       | A harness process on pipes `oxd` owns: each stdout line delivered as an event without blocking the reader, stderr logged with its tail kept, and the exit delivered after the last line.                                                                                                                                                                                    |
| `claude`        | The Claude Code harness: launching and initializing `claude`, its stream-json wire format, and its `Agent` state machine.                                                                                                                                                                                                                                                   |
| `ur`            | Ur's harness in `oxd`: starting `ur` and adapting its reports to an `Agent`, and running `ur -ask`.                                                                                                                                                                                                                                                                         |
| `pi`            | The Pi harness: starting `pi --mode rpc` with Ox's extension, adapting Pi's RPC records to an `Agent`, routing its tool calls, checking its models at startup, and running `pi -p`.                                                                                                                                                                                         |
| `ur/wire`       | The line protocol between `oxd` and `ur`: commands on `ur`'s stdin and events on its stdout.                                                                                                                                                                                                                                                                                |
| `autocheck`     | Each permission mode's routing of a tool call, Auto's bash rules that run, judge, or ask a shell command, and the decision model client for the commands they judge.                                                                                                                                                                                                        |
| `ur/engine`     | The `ur` program: streaming chat completions, shell command execution, and JSONL conversation persistence.                                                                                                                                                                                                                                                                  |
| `openrouter`    | The OpenRouter API key's source: a Keychain item, or a key in memory.                                                                                                                                                                                                                                                                                                       |
| `pairing`       | The [iPhone pairing](protocol.md#iphone-pairing): making the certificate and secret, keeping them in the pairing file, the TLS configuration of the iPhone port, the pairing code, and the proofs.                                                                                                                                                                          |
| `fake`          | In-process echo harness used by tests.                                                                                                                                                                                                                                                                                                                                      |

## Sessions

### State ownership and locking

Session state is split strictly between `Server.mu` and per-session goroutines.
Each connection handles incoming requests on separate goroutines, and each
connection writes through its own queue.

| Owner             | Owns                                                                                                                                                                                                           | Access rule                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Server.mu`       | Workspace and session membership, untaken reports, archived and pinned flags, each session's published state, each session's phase in `session.life` (written only by the session's owner), and shutdown flag. | Membership and archive changes and `workspace/list` queue messages under this lock so every connection sees one order. Never held while launching a harness, running git, or handing input to an agent, and held while posting to a session only for a new top-level session's first operation, which its just-started goroutine takes. `Server.connsMu`, which guards the connection set, is taken after it. |
| `Server.connsMu`  | The open connections and the pairing in force.                                                                                                                                                                 | An iPhone's proof is checked and its connection added, and `iphone/unpair` replaces the pairing and closes the iPhones' connections, under this lock, so no connection outlives the pairing that admitted it.                                                                                                                                                                                                 |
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
  its park timer, `phaseDeleting` with the delete's reply, or `phaseEnded`. A
  session is built parked, and every later read or change of `life` is a method
  in that file. `enterLocked` is the one writer of the phase, under `Server.mu`,
  and at the end of a delete re-checks report delivery for the session and the
  session it reports to. The session's owner, its builder until its goroutine
  starts, reads the phase without the lock; any other goroutine holds
  `Server.mu` and reads only which phase it is.
- **Pending settings:** The session goroutine owns the user's pending model and
  effort choice and the input held behind it. A parked session has neither.
- **Resume tokens:** The session goroutine holds the harness's conversation
  token, saves it on `OnResumable`, and passes it on later starts.
- **Persistence order:** Workspace and session membership changes are stored
  before they are applied in memory. Each conversation event is stored as it
  arrives, and its row's ID is its history position.
- **Read positions:** A session's read position is stored in `reads`, moves only
  forward, and goes with the session. Its latest finished turn is the position
  of its latest recorded `result` or `exited`, loaded at startup. A session is
  unread when it reports to no other session and that turn is past its read
  position. `session.unreadLocked` is the one place that decides it, and every
  change to either position announces the change in the critical section that
  made it. A database from before read positions starts each session read.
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
   the archived flags under `Server.mu`. The hold's `release` then stops the
   target's agent and releases the descendants to stop theirs, and each released
   descendant hands back a copy of its `retired`. Otherwise `release` releases
   them unchanged.
4. For a top-level worktree session, `removeArchivedWorktree` waits on every
   `Reaped` channel in the family's `retired`, then removes the worktree with
   the same checks, which `discard_changes` skips. The goroutine stays busy
   until the removal ends, and every unarchive in the family goes through it,
   since a descendant's is refused while its parent is archived, so no member
   starts in the folder while it is removed.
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
session's directory and workspace there and runs git on a goroutine of its own,
which replies, since the reply reports files and no session state. `Close` sets
the shutdown flag under `Server.mu` and waits for sessions.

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
  destroy["destroy on session goroutine"]
  check["Check worktree for unsaved work"]
  refused["Reply refusal (session unchanged)"]
  stop["Enter phaseDeleting, stop agent"]
  wait["Delete goroutine waits on retired Reaped channels"]
  gitrm["Remove git worktree"]
  done["Post outcome back to session goroutine"]
  ok["Delete row, unpublish, enter phaseEnded"]
  fail["Enter phaseParked, deliver held reports, reply error"]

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
  loads.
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

`oxd` owns the OpenRouter API key, in one source: Ox.app's `oxd` keeps it in a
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
  interrupted call's outcome when resuming.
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
[Pi's RPC protocol](harnesses/pi.md).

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

| Phase          | Meaning                                                                                                                                              | Leaves on                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `starting`     | Pi has not answered `get_state`; inputs sent meanwhile wait unwritten. Past the startup limit, Ox has asked Pi to exit, and the exit ends the start. | `get_state` matches, mismatch, exit, `Stop`. |
| `ready`        | Inputs are written, one `prompt` outstanding at a time.                                                                                              | Configuration, interrupt, exit, `Stop`.      |
| `configuring`  | `set_model`, `set_thinking_level`, and `get_state` run in turn; inputs wait unwritten.                                                               | `get_state` read back, exit, `Stop`.         |
| `interrupting` | Waiting for the outstanding `prompt`'s answer, then for `abort`'s; inputs wait unwritten, and dialogs are cancelled.                                 | `abort` answered, exit, `Stop`.              |
| `exited`       | The agent has ended and dropped every untaken input.                                                                                                 | —                                            |

- **Inputs:** Each input is written as a `prompt` that steers, once Pi has
  answered the one before and is not compacting. `sent` counts the inputs
  written and not yet taken; Pi's next user message takes the oldest.
- **Interrupts:** Drop every unwritten input. While Pi runs or holds inputs, the
  agent waits for the outstanding `prompt`'s answer, cancels every open dialog,
  since Pi answers `abort` only once none is open, writes `clear_queue` and
  `abort`, and on `abort`'s answer drops the inputs Pi held.
- **Resume:** The resume token is Pi's session file, reported at the first
  completed non-system message after a new session or fork starts. `resumeFlag`
  chooses `--fork` when the recorded directory differs from the run directory;
  see [Pi's resume behavior](harnesses/pi.md#resume).
- **Startup check:** `pi.Harness.CheckEfforts` reads Pi's catalog once, and
  `cmd/oxd` applies the [configuration checks](../configuration.md) through
  `config.Withhold`.

### The Fake agent

`internal/fake` implements the same `Agent` interface in process for server
tests and the web client's benchmark; its
[test prompts](../../internal/fake/fake.go) drive approvals, background work,
running turns, reasoning, usage and context reports, image results, and
deterministic streams: `stream` streams a long reply line by line, and `play`
publishes the updates in a JSON Lines file at a set pace.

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
| `GET /images/{session_id}/{image_id}` | Fetches an image with [`session/image`](protocol.md#sessionimage) on a connection of its own, so image data never travels `/events`.                                                                                                           |

`ox` answers only a `Host` of `localhost`, `127.0.0.1`, `[::1]`, the web
address's host, or `tailscale_ip`, refuses a cross-origin `POST`, and forbids
framing, so a page on another origin cannot reach `oxd` through DNS rebinding or
clickjacking.

## Web client

The web client is a React app in `cmd/ox/web/src`. It reaches `oxd` through the
[relay](#web-relay): on each `connection` event it loads the listing
(`workspace/list`), the catalog (`harness/list`), and the selected session
(`session/get`), nothing more, and it keeps that stream open as
[Connection](#connection) describes.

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

### State

One store module owns everything components show except the route, which the URL
holds, as [Navigation](#navigation) describes. Its state is immutable, replaced
on each change, with unchanged parts kept by reference. It holds the selected
session's load, `session/get` in flight, answered, or refused, and drops a reply
for a session no longer selected. The layout's own state, which layout applies,
the column widths, and whether the sidebar and inspector show, stays out of the
store, as [Layout](#layout) describes. Components read the store through
`useOx(select)`, built on React's `useSyncExternalStore`. A selector returns a
value held in the state or a primitive, never a new object, so a component
re-renders only when what it reads changes. The store is a module singleton with
no state library and no React context, since context re-renders every consumer
and selectors over `useSyncExternalStore` are all a library would add.

### Layout

`useLayout` picks the desktop or phone layout by `matchMedia` on the
`--phone-max-width` token. `App` renders one of them and marks `<html>` with
`data-layout`, and `tokens.css` overrides the tokens whose phone value differs
under `[data-layout="phone"]`, so a shared component reads one token in either
layout. The desktop's column widths and the sidebar's and inspector's visibility
are `DesktopLayout`'s state, starting from the tokens on each load, and a resize
keeps the detail at its minimum width. The phone's level is the route's depth:
the sidebar, the session, its files, and a file. It renders every level up to
that one and shows only the deepest, so a lower level keeps its scroll and state
under the ones above it.

### Navigation

The URL's hash names the route: empty for none, `#<session>`,
`#<session>/files`, or `#<session>/files/<path>`, each segment URI-encoded.
`navigation.ts` owns the page's history and is the route's one source; nothing
else holds the selection. Only the phone's Files and file levels are history
entries: opening one pushes an entry, so a pushed entry's previous entry is its
parent. Back pops a pushed entry, and otherwise, for a level reached by a link
or a typed URL or for the session level, replaces the entry with the parent.
Selecting a session replaces the entry. A URL change takes the page straight to
the level it names, and a URL naming another session names none of its files, so
an open file closes.

### Streaming bursts

The connection queues `oxd`'s lines and applies them once per animation frame
while the page is visible, and after 50 ms while it is hidden, as one batch that
notifies the store's subscribers once. Applying each line on its own spends
twice the main thread on a fast stream, which the iPhone cannot spare. A batch
ends at a response, and the lines after it wait for a task of their own, so the
response's callbacks see every update `oxd` sent before it and none after, as
the snapshot rules of [`workspace/list`](protocol.md#workspacelist) and
[`session/get`](protocol.md#sessionget) require.

### Long lists

The sidebar and the file tree render every row, since thousands of simple
memoized rows mount within two frames. The transcript, whose rows are Markdown
and highlighted code, lays out a window of its newest rows that grows upward as
the reader nears its top, correcting the scroll offset so rows in view stay put.

### Styling

`src/tokens.css` is the one home of design values: custom properties on `:root`,
each color a `light-dark()` pair that follows the system scheme. `src/base.css`
holds the element rules every page shares. Each component styles itself in a CSS
module beside it, such as `Button.module.css` beside `Button.tsx`, and reads
values only through `var(--…)`. The Biome plugins in `cmd/ox/web/lint/` refuse
raw colors and lengths, and literal inline styles, everywhere else.

## SwiftUI client

The Mac Swift package build and the iOS Xcode target use the same `OxKit`
library and SwiftUI session views. `OxKit` holds the wire types, the connection,
the store, the sidebar tree, the new-session drafts and their folder, the
transcript, the approval drafts, Markdown chunking, and the transcript's
scroll-follow rule and window of rows. Mac-specific code handles flags, daemon
launch, AppKit editing and image selection, and notifications. The iPhone scene
owns its pairing, saved in a Keychain item that stays on the device, and the
store for that pairing. It keeps that store across foreground and background
transitions so the existing drafts and selection stay with their Mac.

### One ordered stream

The app applies oxd's lines in the order oxd sent them, on the main actor.
Delivery groups lines without reordering or dropping any. That order is what
lets the app rely on the snapshot rules of
[`session/get`](protocol.md#sessionget) and
[`workspace/list`](protocol.md#workspacelist). Membership, archive, and pin
events are queued under `Server.mu` with the listing, so the same rule holds for
them.

- **`Connection`** owns the ordered byte stream, request IDs, and each pending
  request's reply decoder. It is a Network framework `NetworkConnection` to
  oxd's Unix socket on the Mac or, on iPhone, over TLS to the iPhone port of the
  Mac it is [paired](protocol.md#iphone-pairing) with; `dial` returns it once it
  is ready and, on iPhone, once both sides have proved they hold the secret, and
  fails after 10 seconds. A Mac that serves another certificate, refuses the
  iPhone's proof, or fails its own fails the dial with `Unpaired`, which the
  store does not retry. `send` takes the next request ID and queues the request;
  the writer records the request's reply decoder before writing it. One task off
  the main actor writes queued requests in order and reads, frames, and decodes
  `Inbound` lines, which it queues in order. `next` returns every line queued
  since the last call, waiting for one when none is queued. End of stream or any
  transport error queues `.closed` last; cancelling ends the lines without
  `.closed`. Once the queue is empty after either, `next` returns nil.
- **`Store`** is `@MainActor @Observable` and owns everything the views show:
  the link, the listing, the catalog, the selection, the transcript load, each
  session's chat, the new-session drafts, the sidebar actions in flight, the
  `session/mark_read` requests in flight, the alert, the confirmation waiting on
  the user, the selected session's image loads, the image shown, whether the
  file tree is on screen, and the selected session's file tree and file shown.
  The drafts whose prompt holds more than whitespace or an image are also saved
  on disk; the rest is in memory and ends with the app. The image loads, the
  image shown, the file tree, and the file shown also end when the selection
  changes. One main-actor task per dial awaits the connection. It then applies
  everything `next` returns in one `Store.apply` call, in order, and waits 50 ms
  before asking again, so a line arriving on a quiet connection applies at once
  and a burst applies together at most once per 50 ms. Lines from a connection
  that is no longer the store's are ignored. A `workspace/list` reply replaces
  the listing, a `harness/list` reply the catalog, and a `skill/list` reply the
  skills, asked for each time a draft whose harness offers skills becomes a
  slash token. While `session/get` is pending, the selected session's updates
  are dropped. The store records what each request in flight settles, and its
  reply, or the lost connection, goes to that one workflow. A request for state
  the store discards, such as the previous selection's `session/get` or a
  draft's `workspace/get` for a workspace it left, is forgotten, and its reply
  ignored. The file tree lists its folders and `session/list_changes` only while
  it is on screen: when it comes on screen, when the selection changes, and
  after each of the selected session's tool results and the end of its running
  turn. A file request asked for while one for the same target is in flight is
  sent once more when that one settles, so a burst of refreshes sends at most
  two. One `session/list_changes` is in flight at a time, across sessions: a
  selection change leaves it running and ignores its reply, and the new
  selection's listing follows it.
- **Reconnect.** After a failed dial or `.closed`, the store dials again after a
  second. Each new connection reissues `workspace/list`, `harness/list`, with a
  selected session `session/get`, with a selected draft still waiting on it
  `workspace/get`, `session/image` for each image load in flight,
  `session/read_file` for a file read in flight, and, while the file tree is on
  screen, `session/list_folder` or `session/list_changes` for each listing in
  flight; the previous transcript stays shown until the reply replaces it. On
  iPhone the scene suspends the store's connection and retry in the background
  and starts it in the foreground. Suspending cancels the dial or connection
  task, and the link stays down while a dial is in progress.

### Starting oxd

On Mac, Ox.app without `--socket` owns the default socket. At launch it dials
that socket once, and when nothing answers, `DaemonLauncher` starts the `oxd` in
Ox.app's helper app, `Contents/Helpers/oxd.app`, as `<login shell> -l -i -c
"exec '<oxd>' -menu-bar '-socket=<socket>'"`, so `oxd` gets the user's
environment and agrees with the app on the socket. The helper's own bundle ID
and `LSUIElement` make LaunchServices register `oxd` apart from Ox.app, so
opening Ox.app launches Ox while `oxd` runs, and keep `oxd` out of the Dock.
`ox-mcp` and `ur` sit beside `oxd` in the helper. `DaemonLauncher` spawns `oxd`
with `POSIX_SPAWN_SETSID`, stdin on `/dev/null`, and stdout and stderr appended
to the [`oxd` log](../storage.md#ox-files), so no pipe or process group ties
`oxd` to the app. With `--socket`, the app only dials.

`DaemonLauncher` owns the one process it starts and its state: `idle`,
`starting(pid)`, or `failed(reason)`. Every Mac dial of the `Store` goes through
it. A process-exit source on the main queue reaps the process; an exit while
`starting` becomes `failed` with the exit status and the log's last line. A
failed dial throws `LaunchError.starting` while `starting`, which the `Store`
treats as a link down with no error, and the `failed` reason in place of the
dial error once the start has failed, so it shows under "Can't Connect to oxd".
A successful dial moves it to `idle`, after which an exit only reaps, and the
`Store` shows the lost connection as for any `oxd`. Both run on the main queue,
so a dial and the exit never interleave. An app that quits first leaves the
reaping to launchd.

The iPhone pairs by scanning the code in Ox.app's Settings, which show
[`iphone/pairing`](protocol.md#iphonepairing)'s code as a QR code and replace it
with [`iphone/unpair`](protocol.md#iphoneunpair). The iPhone dials the code's
host and port until the user enters another, such as the Mac's Tailscale name;
the fingerprint and secret stay the scanned ones. Whatever launches Ox in a
simulator passes the code as the `-pairing` launch argument instead.

### Sidebar and transcript

`sessionGroups` groups oxd's listing into current and archived sessions by
workspace, in oxd's order, and leaves out the targets of a delete or workspace
removal in flight. Each workspace's current group also lists its drafts, newest
first. `shownGroups` turns those into the workspace groups of the sidebar's
Active, Workspaces, and Archived sections, where `activeSessions` keeps Active's
pinned and active families and Active leaves out workspaces with nothing to
list; Active and Workspaces list each workspace's drafts above its sessions.
`Selection` is what the detail shows, a session or a draft, and `SidebarRow`
pairs one with the group its row shows in. `Store.section` is the section the
sidebar shows, `Store.collapsed` holds the workspace groups the user closed, and
`Store.openFamilies` the session rows whose children the user opened.
`sidebarEntries` lays out a group's rows with their depth; a closed family still
shows each session beneath it that waits on the user, with the sessions between.
`sessionMark` picks what a session's row shows at its trailing edge: waiting,
running, unread, background work, or its age. `sidebarOrder` lists the shown
section's rows from top to bottom for Previous and Next Session from the same
two functions, and `Store` keeps the group of the row the user chose, from which
`selectedRow` picks the one row the sidebar highlights. `Transcript` is built by
one reducer from both the `session/get` history and the live stream, so both
give the same rows. A row is the unit the view lays out: a prompt or reply is
one row per Markdown chunk, split where a chunk parses on its own as it does
within the whole text. Closed chunks are parsed once; the open reply's tail is
parsed as it renders. `LiveTranscript` projects the reducer onto observable row
identities and independent metadata. A growing tail invalidates its row, not the
row list, composer, or session menu. The Mac detail hosts its session content in
a separate SwiftUI graph sized by the split view.

The transcript view lays out every row in its `Window`, so the scroll view's
content has its exact height. `Follow` decides whether the view follows its
bottom, and while it does, every change of the content or of the view's size
that leaves the view off its bottom scrolls it there. While the view follows its
bottom, the window starts with the newest 12 rows on the Mac and 200 on the
phone. It grows to cover at least one and a half viewports if there are more
rows to show. While filling, the first row holds as new rows arrive, until the
window reaches that height. The fitted row count then defines the following
window's capacity. Away from the bottom, the window's first row holds. `Window`
extends it 200 rows earlier when a scroll ends in the upper half of the content,
and once the view lays those rows out, it gives the offset that moves the view
down by the height they add, so the rows in view stay in place.

`oxd` answers requests concurrently, so the catalog can arrive after a
transcript or an approval. A tool row keeps the harness's tool name and a
compact input, and Ox.app works out Ox tool labels from `Store.catalog` when it
draws them. `Store.canAllow` allows an approval only once the catalog has
arrived.

### Unread

A session is seen while it is the selection, its transcript is live, and
`Store.frontmost` is true: on Mac, the main window is key; on iPhone, the scene
is active. `Store.markSeen` then sends `session/mark_read` with the session's
listed `unread` position, after a `session/unread` event, a `workspace/list`
reply, a transcript reply, and a change to `frontmost`. A live transcript
already shows the turn at that position, since its updates precede its
`session/unread` event and a `session/get` reply includes every update before
it. `Store.marking` holds each request in flight, and `Store.isUnread` is the
listed `unread` except while a request for that position is in flight, so
opening a session clears its mark at once. A reply or the lost connection ends
the entry; the listing and events hold the position.

### Chat

`Store.chats` holds one `Chat` per session the user has acted on: its pending
and completed image attachments, its outgoing prompt, its one request in flight,
the error the composer shows (that request's, or why images were not attached),
and its approval drafts and answers. The unsent text is `Store.texts`. It lasts
for the app's life and ends with `session/destroyed`; a new-session draft's chat
ends with the draft. The store sends a chat's requests only on the user's Send,
Return, Stop, or settings change.

- **One request per session.** `ChatRequest` is a send, a configuration, a Stop,
  or the draft's creation, so they exclude one another and oxd takes them in the
  order the user made them. A send's and a creation's prompt lives in its
  request. A configuration's patch lives in its request, and the shown settings
  are the transcript's, from `session/get` and `session/configured`, with that
  patch laid over them. A reply settles the request whose ID it carries;
  `.closed` fails every request in flight with `lost connection to oxd`.
- **Outgoing prompt.** Send moves the draft into its request until the reply
  names its `message_id`, then holds it as `sent` under that ID. The transcript
  shows it as pending until oxd's queue shows an input while the request is in
  flight, or its ID once sent. A `prompt` update with the sent ID ends it, and a
  matching `prompt_cancelled` update, a refusal, or a lost reply returns its
  text and images ahead of the draft's. The store applies these updates to the
  chat of every session, selected or not. A send's success reply, and a
  `session/get` reply while no request is in flight, reconcile the sent prompt
  with the transcript: queued keeps it, taken ends it, and absent returns it.
- **Availability.** `canSend`, `canStop`, and `canConfigure` read the link, the
  live transcript, the session's archived flag and state, the chat's request,
  and its image attachments.
- **Image attachments.** The chat holds each active import, including while a
  draft's chat moves to another workspace or becomes a session. A result can
  settle only the chat that still holds that import. The iPhone normalizes
  photos and provider images off the main actor before the store applies the
  prompt's image size limit.

`Store.newSessions` are the new-session drafts, oldest first, each from New
Session until its session is created, the user discards it, or its workspace is
removed. Each holds its ID, its form, and whether its workspace is in a
repository, asked with [`workspace/get`](protocol.md#workspaceget) when the
draft shows. Its text, images, error, and creation live in the chat under its
ID, which holds a `-` outside base58, so the composer works on it as on any
session's. `Store.draftLabels` holds the sidebar title of each draft the sidebar
lists: one whose prompt holds more than whitespace or an image, or is being
created. The title is the prompt's first line that holds more than whitespace,
trimmed, or New Session for images alone. New Session shows the selected draft
while the sidebar does not list it, and otherwise starts a new one; selecting
anything else ends a draft that holds nothing, with any image it is loading. The
form changes only through `editNewSession`, which does nothing while the
creation is in flight, and the model only through `NewSessionForm.choose`, which
keeps the effort valid for it. A new workspace takes a new `workspace/get`; an
answer about the old one no longer matches and is ignored. `create` sends a
worktree only when the user chose one and oxd reported a repository. Discard
Draft ends a draft while no creation is in flight.

`DraftFolder` saves the drafts whose prompt holds more than whitespace or an
image, after each change to them: `drafts.json` lists their IDs, forms, and text
in order, and `images/` holds each image in a file named by its ID, so a
keystroke rewrites only the list. A save that fails is logged and tried again on
the next change. The store reads the folder when it starts, leaving out a draft
whose prompt holds nothing, as when its only image is gone. Each oxd has its own
folder, since a draft names one of its workspaces: on Mac, the
[drafts folder](../storage.md#ox-files), or `drafts` beside the `--socket`
socket; on iPhone, a folder under `drafts` in the app's Application Support
folder named for the pairing's fingerprint, whatever endpoint the store dials.

The creation is the draft chat's request, `session/create` carrying the prompt.
Send takes the prompt into the request, so the draft shows it at once, and it
settles as a send's does. The reply carries the session ID and the first
prompt's message ID, moves the chat and its unsent text to that session, ends
the draft, and selects the session if the draft is shown. A refusal or a lost
connection returns the prompt to the draft with the error. `workspace/removed`
for a draft's workspace, or a listing without it, ends the draft and its chat.

### Approvals

`Transcript.approvals` is the only holder of pending approvals, in arrival
order: the `session/get` snapshot sets it, an `approval` update appends unless
the ID is present, and `approval_answered` and `approval_cancelled` remove by
`request_id`. An approval's `input` is a `JSONValue`, so Allow sends it back to
oxd as received.

`Chat` keeps two facts per approval, keyed by approval ID, since an approval
belongs to one session:

- **`drafts`** are the unsent answers, a card's or a form's, so they survive
  selecting another session and a refused answer. An `approval_answered` or
  `approval_cancelled` update ends the draft for any session, and a
  `session/get` reply drops the drafts of approvals it no longer holds.
- **`answering`** maps an approval to either its `session/approve` request in
  flight or an accepted answer. `Store.waiting` derives the approvals without
  entries. A refusal removes the entry; a successful answer remains until the
  approval ends or the connection closes. A snapshot drops entries for approvals
  it does not hold.

### Menu commands

The Session menu and the buttons read the same rules in `Store`: `canSend`,
`canStop`, `settingMenus` (choices, current value, and whether each setting can
change), `front` (the top waiting approval), `canAllow` and `canAnswer` with
`allow` and `deny`, and `sidebarNeighbors` (the rows Previous Session and Next
Session select). Deny also declines a question form. The menu acts on the
selected session or draft. A draft's Send creates, and its one action is Discard
Draft.

The context menus, the Session and File menus, the toolbar, and the detail's
Unarchive button read the sidebar predicates in `Store`: `canArchive`,
`canUnarchive`, `canPin`, `canDestroy`, `canRemoveWorkspace`, `canAddWorkspace`,
`canNewSession`, `canCreate`, and `canDiscard`. Each reads the link, the
listing, and `Store.actions`, or the draft's chat. `Store.actions` maps each
sidebar request in flight to its target; only its reply or `.closed` removes it.
A refusal or `.closed` raises the alert, except an archive's unsaved-work
refusal (`Reply.unsavedWork`), which sets `Store.confirmation` to ask to archive
anyway with `discard_changes`. Delete and Remove Workspace set
`Store.confirmation` too, and `confirm` checks the rule again before it sends.

### Notifications

`Store` decides each notice and withdraws it. A notice has a `NoticeKey`: an
approval's `.approval(id)`, withdrawn when the approval ends, or a session's
`.turn(id)`, posted by a live `session/unread` event while the app is not in
front, replaced by the session's next turn notice, and withdrawn by
`session/read`, a destroy, or a listing that shows the session read. A listing
posts no notice. A `Notifier` shows it: `AppNotifier` posts the macOS
notification, and a click selects the notice's session through `Store.select`.
