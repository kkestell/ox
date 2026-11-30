# Ox architecture

`oxd` keeps workspaces and agent sessions, runs their harnesses, and serves
clients over a Unix socket. `ox` serves the [web UI](#web-ui).

## Runtime overview

```mermaid
flowchart LR
  browser["Browser (cmd/ox/web)"]
  ox["ox (HTTP relay + embedded UI)"]
  oxd["oxd (daemon)"]
  db[("SQLite (ox.db)")]
  claude["Claude Code (claude -p)"]
  oxmcp["ox-mcp (stdio forwarder)"]
  ur["ur (OpenRouter + local shell)"]
  urfiles[("Ur JSONL files")]
  fake["Fake harness"]
  github["GitHub (gh + api.github.com)"]

  browser -- "SSE /events, POST /rpc, GET /images, GET /workspace-image" --> ox
  ox -- "Unix socket (JSON-RPC 2.0)" --> oxd
  oxd --> db
  oxd -- "stream-json" --> claude
  claude -- "MCP stdio" --> oxmcp
  oxmcp -- "Unix socket (mcp/attach)" --> oxd
  oxd -- "JSON lines on stdio" --> ur
  ur -- "MCP stdio" --> oxmcp
  ur --> urfiles
  oxd --> fake
  oxd -- "gh CLI, GraphQL over HTTPS" --> github
```

## Packages

Each package of `oxd` depends only on the packages beneath it. The server and
each harness meet only at `internal/agent`; `cmd/oxd` gives the server each
harness by name, with its `Start` function and its prompt and configuration
checks. `cmd/ur` is its own program: `oxd` links only Ur's harness and the wire
protocol it shares with `ur`.

```mermaid
flowchart TD
  oxmcp["cmd/ox-mcp"]
  oxd["cmd/oxd"]
  urcmd["cmd/ur"]
  paths["internal/paths"]
  config["internal/config"]
  store["internal/store"]
  claude["internal/claude"]
  children["internal/children"]
  fake["internal/fake"]
  ur["internal/ur"]
  engine["internal/ur/engine"]
  wire["internal/ur/wire"]
  process["internal/process"]
  server["internal/server"]
  jsonrpc["internal/jsonrpc"]
  agent["internal/agent"]

  oxd --> paths
  oxd --> config
  oxd --> store
  oxd --> children
  oxd --> claude
  oxd --> fake
  oxd --> ur
  oxd --> server
  claude --> agent
  claude --> process
  fake --> agent
  ur --> agent
  ur --> process
  ur --> children
  ur --> wire
  process --> agent
  process --> children
  urcmd --> engine
  engine --> wire
  engine --> agent
  wire --> agent
  server --> config
  server --> store
  server --> jsonrpc
  server --> agent
  server --> github
```

| Package      | Owns                                                                                                                                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/ox-mcp` | Bridging a harness's stdio MCP client to `oxd`'s socket for one session: attaching, then copying lines in both directions.                                                                                              |
| `cmd/ur`     | Running the `ur` program, which `oxd` starts for each running Ur session and for each one-shot Ur request.                                                                                                              |
| `cmd/oxd`    | Resolving socket, database, and config paths, checking configured harnesses, and holding the socket until sessions stop and every process in `children` exits. A second stop signal kills `children` and exits at once. |
| `paths`      | XDG locations of the configuration, database, socket, Ur conversation directory, and session worktrees (`cmd/oxd` flags can override them; `cmd/ox` uses `paths` for the socket and config).                            |
| `config`     | Writing the built-in default to a missing config file, loading each harness's models and efforts, the defaults, and the titling model, and validating settings against them.                                            |
| `server`     | Client and MCP connections, each session's goroutine and agent, method dispatch, and error codes. Each connection writes through its own queue so sessions never wait on a client.                                      |
| `store`      | SQLite database of workspaces, sessions, `children`, `worktrees`, `archived`, `pinned`, session events, and images, held exclusively through an adjacent lock file from open to close.                                  |
| `jsonrpc`    | Request validation and the response and notification types.                                                                                                                                                             |
| `agent`      | The `Agent` interface, `Start` and one-shot `Ask` functions, prompt and config checks, options, and shared updates, snapshots, settings, and errors.                                                                    |
| `children`   | The set of child processes `oxd` waits for on shutdown and kills on a second stop signal. A process joins on start and leaves once reaped; none can start after the set is killed.                                      |
| `process`    | A harness process on pipes `oxd` owns: each stdout line delivered as an event without blocking the reader, stderr logged with its tail kept, and the exit delivered after the last line.                                |
| `claude`     | The Claude Code harness: launching and initializing `claude`, its stream-json wire format, and its `Agent` state machine.                                                                                               |
| `ur`         | Ur's harness in `oxd`: starting `ur` and adapting its reports to an `Agent`, and running `ur -ask`.                                                                                                                     |
| `ur/wire`    | The line protocol between `oxd` and `ur`: commands on `ur`'s stdin and events on its stdout.                                                                                                                            |
| `ur/engine`  | The `ur` program: streaming chat completions, shell command execution, and JSONL conversation persistence.                                                                                                              |
| `fake`       | In-process echo harness used by tests, and scene player for the README's screenshots.                                                                                                                                   |
| `github`     | Reading the gh CLI's github.com accounts and their open pull requests through GitHub's GraphQL API, answering with the last fetch and refreshing it in the background once it is a minute old.                          |

## Sessions

### State ownership and locking

Session state is split strictly between `Server.mu` and per-session goroutines.
Each connection handles incoming requests on separate goroutines, and each
connection writes through its own queue.

| Owner                     | Owns                                                                                                                                                                                                             | Access rule                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Server.mu`               | Workspace and session membership, untaken reports, archived and pinned flags, each session's `activeAt`, `deleting` (written only by the session goroutine), shutdown flag, and admission to `Server.creations`. | Membership and archive changes and `workspace/list` queue messages under this lock so every connection sees one order. Never held while posting to a session, launching a harness, running git, or handing input to an agent.                                                                                       |
| Session goroutine         | Settings, resume token, history, active agent, park timer, a reporting session's step and accepted `send_message` IDs, and `exiting`.                                                                            | Every request reading or changing this state (including archive) posts an operation here. Responses are queued from here—at once, on the finishing event for Claude config changes, or after all members stop for archive—so each response lands strictly after updates it reflects and before updates it does not. |
| Unarchive, Pin, and Unpin | Archived and pinned flags and `activeAt` (under `Server.mu`).                                                                                                                                                    | Look up the session, refuse what they refuse (a child with an archived parent for unarchive; a child for pin and unpin), set the flags and `activeAt` across the sessions they change, and queue the response in one critical section without posting to a goroutine.                                               |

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

- **Startup:** `oxd` loads stored workspaces and sessions at startup, all
  parked. Every session has an Ox-assigned ID and a `directory` fixed at
  creation (its workspace's path, its worktree copy, or the directory
  `create_session` resolved for a child).
- **Resume tokens:** The session saves the harness's conversation token on
  `OnResumable` and passes it on later starts. An empty token clears it so the
  next start begins a fresh conversation. See the
  [session lifecycle](protocol.md#workspaces-and-sessions).
- **Persistence order:** Workspace and session membership changes are stored
  before being applied in memory. Each conversation event is written to the
  store as it arrives; see
  [the snapshot and history contract](protocol.md#sessionget). A session keeps
  adopted settings and updated or cleared resume tokens in memory even if
  storing them fails.
- **Input acceptance:** The agent owns every untaken input (user prompts and
  messages) with its ID, text, and attribution until taken or dropped. The
  session hands inputs to the agent as they arrive, starting a parked session
  first, and refuses a user prompt while any input is untaken.
- **Inter-session reads and messages:** `send_message` posts to the recipient's
  goroutine, `list_sessions` captures each entry on its owning goroutine, and
  `read_session` reads the target's snapshot and history on its goroutine
  without starting it.
- **Parking:** The session arms its park timer whenever the agent is `Parkable`
  and stops it when it ceases to be `Parkable`, restarting the full period each
  time. Firing the timer stops the agent at once while its process exits in the
  background.

### Archiving

An archived session has no running agent, and every child of an archived session
is archived.

1. Archive runs on the target session's goroutine and walks descendants
   breadth-first.
2. It posts a hold operation to each descendant (ancestor before children, so no
   new children can be created on a held parent). Each member reports whether it
   is parked or its agent is idle, which the harness answers from its own state,
   counting a configuration in progress as busy, then waits.
3. If every member is free, archive stores and sets the archived flags under
   `Server.mu`, stops its own agent, releases the descendants to stop theirs,
   and replies once every member has stopped. Otherwise it releases them
   unchanged.
4. Two concurrent archives in the same family cannot deadlock because holds
   travel strictly from ancestor to descendant.

The single path that starts a parked session on input refuses archived sessions,
and `create_session` refuses an archived caller.

**Auto-archive.** When the configuration sets a period, a `Server` goroutine
started by `New` sweeps at a tenth of the period, at most a minute apart. Under
`Server.mu` it collects the top-level sessions whose family is idle by
`familyIdleLocked`: the top-level session is neither archived nor pinned, and
every member is `parked`, not deleting, and has had no activity for the period.
A session's `activeAt` moves on every update except `parked`, on a settings
change, on unarchive, and on unpin; at load it is the time of its last stored
event other than `parked`. The sweep posts an archive to each such session in
turn and waits for it. That archive runs the hold walk above and checks
`familyIdleLocked` again in the critical section that sets the flags, so a pin,
prompt, or unarchive since the sweep wins. `Close` stops the sweep before it
ends the sessions.

### Child sessions and reports

A child session holds an immutable `child` value (parent, name, title) stored in
the same transaction as its session row; top-level sessions have none.

**Creation flow (`create_session`):**

1. Validate arguments on the call goroutine, then post to the parent's goroutine
   to resolve inherited settings.
2. Under `Server.mu`, check name uniqueness, archive state, and depth.
3. Without the lock, store the child row and launch its harness (a launch
   failure leaves the child unstored and unpublished).
4. Hand the child's agent its first message. A refusal stops the agent and
   deletes the row.
5. Under `Server.mu`, abort (stopping the agent and deleting the row) if `oxd`
   is shutting down; otherwise publish the child into membership.
6. Start the child's goroutine (requests posted to the child wait until then).

Only a member session's updates are broadcast, so the page first hears of a
child in `session/created`, which carries its state with its first message.

A session belongs to its builder until its goroutine starts. Destroying a
session refuses while it has any children; because children are created only on
the parent's goroutine, none can appear during destroy.

**Started sessions (`create_top_level_session`):** a session the user created
can start a top-level session. The call goroutine finds the workspace, posts
once to the caller's goroutine to refuse an archived or deleting caller and
resolve the settings as for a child, then creates the session through
`createTopLevel` with its first message. As for a child, `createTopLevel` stores
and launches the session and hands it the message off the lock, and publishes it
only once it holds the message; a failure, or a shutdown that arrives meanwhile,
stops the agent, deletes the row, and discards the worktree. The session's
`creator`, stored in a `creators` row with its session row and its title in a
`titles` row, is fixed at creation. Started sessions are not children: they do
not block deleting the creator, are not archived with it, and own their
worktrees.

**Turn reports:**

A session reports to at most one session, its recipient, which
`session.reportsTo` derives from its `child` parent or its `creator`. It keeps a
`reporting` from creation, which holds the untaken reports, guarded by
`Server.mu` beside its published state, and, owned by the session's goroutine,
the `tool_use` IDs of the turn's latest step and of the `send_message` calls to
the recipient that the recipient accepted. When the recipient accepts such a
call, the call posts its `tool_use` ID, from the request's `_meta`, to the
session and answers from there, so the mark precedes the call's `tool_result`.

- On `result`: the session keeps a report unless an accepted call's ID is in the
  step, then clears the step and the accepted IDs.
- On `exited`: the session always keeps a report and clears them.
- A creator can be deleted while its started sessions remain. `reportsToLocked`
  returns nil for a recipient that is no longer a member, and a report to it is
  dropped under `Server.mu`. The `creators` row cascades with either session, so
  after a restart such a session reports to no one.
- A session being deleted is no reporter, takes no reports, and keeps no report.
  Its untaken reports wait, untaken, and the reports to it wait. A delete that
  succeeds drops its untaken reports with the session; one that fails leaves
  both to be delivered as if no delete had been tried.
- **Delivery:** `readyLocked` decides, from facts `Server.mu` guards, whether a
  recipient takes its reports: `oxd` is not shutting down, the recipient is not
  archived or being deleted and is `idle`, `background`, or `parked`, and some
  reporter (`reportersLocked`: its children and started sessions that are not
  being deleted) holds a report. A reporter's state is no input. Every writer of
  those facts (the recipient's published state, a report, an archived flag, a
  delete failing) calls `familyChangedLocked` in the same critical section,
  which posts a delivery to the recipient when `readyLocked` holds. The delivery
  runs on the recipient's goroutine, checks `readyLocked` again and takes the
  reports in one critical section, and after releasing the lock hands them to
  the recipient's agent as one message. Queued messages go first because a ready
  session has no untaken input.
- An ending harness drops its untaken inputs without publishing a state, so a
  session goes from its last state to `parked` with its exit report already
  kept.

### Worktrees

A top-level session created with `worktree` stores its worktree root in a
`worktrees` row written with its session row and fixed at creation (the store
refuses worktrees for children). Ownership comes from that row, so changing the
configured worktrees directory leaves existing worktrees owned. Branch, `HEAD`,
cleanliness, and registration are read live via `server/worktree.go` with stdin
closed and git's stderr surfaced as the error.

**Creation (git never runs under `Server.mu`):** `session/create` and
`create_top_level_session` both go through `Server.createTopLevel`.

1. Under `Server.mu`, run normal creation checks and register in
   `Server.creations`, as every admitted creation does.
2. Without the lock, with `worktree`, create the git worktree under a fresh name
   on a matching branch with hooks disabled, and verify the workspace's copy
   exists inside it, then copy the ignored files the repository's
   `.worktreeinclude` lists.
3. Without the lock, for a session another session started, store it, launch its
   harness, and hand it its first message.
4. Under `Server.mu`, refuse if shutting down or the workspace is gone, return
   the existing session if the same ID appeared meanwhile, or publish the
   session, storing it first when step 3 did not.

Publication is the sole ownership transfer from the request to the session; any
other outcome stops a launched agent, deletes its row, and force-removes the
worktree and branch before replying. `Close` sets the shutdown flag (blocking
new creations), waits for sessions, and then waits for `Server.creations`. A
second stop signal exits immediately and can leave an in-progress checkout
behind (logged with its session ID).

**Ownership:** `Server.worktreeOwnerLocked` maps a physical path to its owning
worktree session. `workspace/create` refuses any path it owns, and
`create_session` refuses a `dir` (resolved physically on the call goroutine)
owned by a session other than the caller's top-level ancestor. Only the owner
and its descendants can run there, and the owner cannot be deleted until its
descendants are gone.

**Deletion and process reaping:**

```mermaid
flowchart LR
  destroy["destroy on session goroutine"]
  stop["Set session.deleting, stop agent"]
  wait["Delete goroutine waits on exiting Reaped channels"]
  gitrm["Remove git worktree"]
  done["Post outcome back to session goroutine"]
  ok["Delete row and unpublish"]
  fail["Clear deleting, deliver held reports, reply error (remains parked)"]

  destroy --> stop --> wait --> gitrm --> done
  done -- "success" --> ok
  done -- "error" --> fail
```

- `Agent.Reaped` closes once every process the agent started has exited (Claude
  reaped by its reader; `ur` reaped by its reader, which then kills the process
  groups of the commands `ur` reported started and not ended). Every dropped
  agent passes through `session.parked`, which appends its `Reaped` channel to
  `session.exiting` and prunes closed ones.
- While `session.deleting` is set, the session keeps answering unrelated
  operations while refusing starts, child starts, and a second destroy. If
  shutdown ends the goroutine first, the delete goroutine replies that `oxd` is
  shutting down.
- Worktree removal checks registration and directory presence live (running git
  in the worktree if present, otherwise in the workspace), so retrying a partial
  delete or deleting after the workspace folder vanished still succeeds.
- Claude ends its Bash tool processes on `SIGTERM`; a Claude killed after the
  ten-second limit can leave tool processes running in their own sessions that
  Ox cannot reach. Starting a session refuses a missing directory.

## Agents

An `Agent` runs one harness instance. `Start` returns immediately in a starting
state and fails only if the harness cannot launch; later startup failures end
the agent with a reason. `Stop` ends the agent at once.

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
  both from the tracker.
- **MCP server:** Each harness receives Ox's MCP server for its session—the
  `ox-mcp` binary beside `oxd`, environment naming the socket and session, and
  the tools allowed without an approval prompt.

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

| Phase           | Meaning                                                                                                                               | Leaves on                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `starting`      | Claude has not answered `initialize`. Holds Claude's last failure output; inputs sent meanwhile wait unwritten.                       | `initialize` response, refusal, startup limit, process exit, or `Stop`. |
| `startTimedOut` | Claude did not answer `initialize` in time and Ox asked the process to exit; the exit ends the start with its stderr tail.            | Process exits or `Stop`.                                                |
| `available`     | Ready for a prompt or configuration, with no input untaken.                                                                           | Prompt or configuration starts.                                         |
| `prompting`     | Client prompts hold the agent. The first untaken input, if any, has been written; `command_lifecycle started` or `cancelled` ends it. | Claude reports `idle` with no input untaken.                            |
| `configuring`   | Control requests are in flight, one at a time; inputs sent meanwhile wait unwritten.                                                  | Last acknowledgement, refusal, write failure, or timeout.               |
| `timedOut`      | A control request went unanswered and Ox asked the process to exit.                                                                   | Process exits.                                                          |
| `exited`        | The agent has ended (any transition here drops all untaken inputs).                                                                   | —                                                                       |

- **Launch and resume:** Ox assigns a fresh UUID for a new Claude conversation,
  tracks the conversation ID Claude reports, and calls `OnResumable` once a
  changed ID is known to be resumable (see
  [transcript timing](harnesses/claude-code.md#session-ids)). Every launch
  registers `ox-mcp` as `ox` and pre-approves its tools (see
  [launch flags](harnesses/claude-code.md#persistent-session)).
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
- **Permissions:** Claude always runs in its own manual mode, and the agent
  applies Ox's permission mode to each `can_use_tool` request. In `auto` it
  answers a request itself, allowing its input unchanged, unless the request
  needs the user or is a `Bash` or `Monitor` command `agent.AutoRuns` refuses;
  that request, and every request in `manual`, becomes an approval. Claude
  reports `requires_action` before every request, so the agent ignores it and
  reports `requires_action` itself when it publishes an approval. A permission
  mode change needs no control request.
- **Parking:** `Parkable` is derived from phase, state, pending approvals, and
  [Claude's reports of background work](harnesses/claude-code.md#8-background-work-and-schedules).
  On a resume whose history has a `CronCreate` call, or after a scheduling tool
  call, only a Stop report with an empty schedule list clears possible pending
  work. See the [parking rule](protocol.md#workspaces-and-sessions).

### The Ur agent

`oxd` starts one `ur` process per running Ur session, in the session's
directory, with the session's settings as flags, and drives it with one JSON
object per line each way ([`internal/ur/wire`](../internal/ur/wire/wire.go)):
`oxd` writes inputs, approval answers, interrupts, and settings, and `ur`
reports each input it takes or drops, its state, transcript updates with a
`tool_result`'s images beside the update, its resume token, each interrupt it
has carried out, and each command's process group as it starts and once it is
killed.

The `ur` process:

- Streams each turn from OpenRouter chat completions with an ephemeral system
  message built from the workspace, OS, date, the Ox session it runs as, and the
  workspace's `AGENTS.md` (never written to the conversation file).
- Starts the forwarder `oxd` names and offers the tools its `tools/list` returns
  beside `shell` and `view_image`. Each Ox tool call runs without approval in
  both permission modes, and its answer is matched by request ID; an answer
  whose call the turn no longer waits on, after an interrupt, is dropped.
- Validates each shell call's arguments once, so the transcript, approval card,
  and executed command share one value. In `auto` it runs a call
  `agent.AutoRuns` allows at once, and asks for approval otherwise.
- Runs each shell call in the session's workspace inside its own process group,
  ending with the call or its turn.
- Answers each `view_image` call at once, without approval in both permission
  modes, with the PNG, JPEG, GIF, or WebP file it names.
- Appends prompts, streamed reply deltas, tool calls, and finished outcomes,
  with their images, to the JSONL file named by its resume token, reconstructing
  an interrupted call's outcome when resuming. Each request carries a run of
  tool outcomes' images in one `user` message after the tool results.
- Stops when its stdin ends, on `SIGTERM`, which `children.KillAll` also sends,
  or when the forwarder exits: it ends the turn, kills its commands' process
  groups, closes the forwarder's stdin, and exits once they are reaped and the
  forwarder has exited. It ignores `SIGINT`.

The adapter in `internal/ur` keeps the inputs written and not yet reported taken
or dropped, the pending approvals, the running turn's input, and the interrupts
written and not yet carried out. It is the one place that tags and times Ur's
updates. It reports `Parkable` when idle, and ends the agent when `ur` exits,
reports the conversation lost, or breaks the protocol. The reader goroutine of
`ur`'s process keeps the process groups of `ur`'s running commands from its
command events, which never reach the adapter. Once `ur` has exited and its
output is read, the reader kills the groups `ur` left running, before `Reaped`
closes, whether or not the agent has ended.

### The Fake agent

Runs no external process and echoes each prompt back (in at most four runs of
words) with its image count. Recognizes these test prompts:

| Prompt                        | Behavior                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `approve <tool> <input JSON>` | Requests approval for that tool call; returns the user's answer as the result. |
| `background <milliseconds>`   | Runs a background task for that duration alongside the turn.                   |
| `wait <milliseconds>`         | Keeps the turn running for that duration before replying.                      |
| `think <text>`                | Streams the text as reasoning before the reply.                                |
| `usage`                       | Reports a 5-hour and a 7-day usage window before the reply.                    |
| `usage reset`                 | Reports the same windows with the 5-hour window already reset.                 |
| `read image`                  | Calls `Read` on `red.png`, whose result is an 8×8 red PNG, before the reply.   |

Its scripted mode plays a scene's turns in place of a model: each session's
first input binds it to the scene session whose prompt or message it holds, and
each input plays that session's next turn. `oxd` built with `-tags screenshots`
runs the scripted mode as `claude` and `ur`, playing the scene file named by
`-scene`.

## Web UI

The web UI in `cmd/ox/web` is a Solid 2.0 TypeScript app built with Vite into
`cmd/ox/web/dist` (`make web`) and embedded in `ox` (`make build`).

`make dev` runs `oxd` and `ox` together at the configured
[`web_address`](configuration.md); pressing Enter, or `make restart`, rebuilds
the web client and binaries and restarts each binary that changed, and `oxd`
when `ur` or `ox-mcp` changed. In a linked worktree, `make dev` keeps its
config, state, and socket under `.state` and serves on a free port. `ox` prints
the URL of each address it serves on once all bind.

### Relay endpoints and security

| Route                                 | Purpose                                                                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /events`                         | Opens a dedicated `oxd` socket connection for the page and relays socket lines as Server-Sent Events.                                                                                                    |
| `POST /rpc`                           | Posts JSON-RPC requests to that page's `oxd` socket (24 MiB cap leaves room for JSON escaping and base64 under [decoded prompt limits](protocol.md#sessionsend)). Returns `503` when the socket is gone. |
| `GET /images/{session_id}/{image_id}` | Fetches an image via [`session/image`](protocol.md#sessionimage) on its own socket so image data never travels `/events`.                                                                                |
| `GET /workspace-image`                | Fetches an image file via [`workspace/read_image`](protocol.md#workspaceread_image) on its own socket, from the query's `path` and `session_id` or `workspace_id`; its `v` only changes the URL.         |

- **Host and origin checks:** `ox` answers every route only when `Host` matches
  `localhost`, `127.0.0.1`, `[::1]`, the host of
  [`web_address`](configuration.md) (or `-web-address`), or the configured
  `tailscale_ip`, and refuses cross-origin `POST` to `/rpc`, preventing DNS
  rebinding from reaching `oxd`.
- **Tailscale listener:** When `tailscale_ip` is configured, `ox` also binds
  that address on `tailscale_port` alongside the web address; both listeners
  serve the same relay and UI.

### Client modules

| File                                                                                                                                                                                                                                                                                                                                            | Owns                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol.ts`                                                                                                                                                                                                                                                                                                                                   | Types for `oxd` methods, updates, and notifications.                                                                                                                                                                                                                |
| `connection.ts`                                                                                                                                                                                                                                                                                                                                 | Opening and reopening `/events`, sending `/rpc` requests, matching replies, and reporting stream errors.                                                                                                                                                            |
| `ox.tsx`                                                                                                                                                                                                                                                                                                                                        | Provider that reloads catalog, workspaces, and the shown session on each connection (updating its snapshot in place), applies notifications, exposes RPC calls, tracks list actions in flight, and owns per-session controls.                                       |
| `attempt.ts`                                                                                                                                                                                                                                                                                                                                    | `createAttempt`: a request in flight and its error.                                                                                                                                                                                                                 |
| `sessionControl.ts`                                                                                                                                                                                                                                                                                                                             | A session's controls (composer text and images, pending approval answers, expanded folders, tab layout, in-flight requests) and the prompt it sends.                                                                                                                |
| `snapshot.ts`                                                                                                                                                                                                                                                                                                                                   | A session's entries, approvals, and settings, built from its updates.                                                                                                                                                                                               |
| `drafts.ts`                                                                                                                                                                                                                                                                                                                                     | New-session drafts saved in browser storage.                                                                                                                                                                                                                        |
| `markdownIt.ts`                                                                                                                                                                                                                                                                                                                                 | The Markdown renderers for chat and files, and incremental rendering of streamed text.                                                                                                                                                                              |
| `clipboard.ts`                                                                                                                                                                                                                                                                                                                                  | Copying text.                                                                                                                                                                                                                                                       |
| `index.tsx`                                                                                                                                                                                                                                                                                                                                     | The entry point: `render(<App />)`.                                                                                                                                                                                                                                 |
| `poll.ts`                                                                                                                                                                                                                                                                                                                                       | Repeating a request on each tick of the provider's clock, or every given number of ticks, while the page is connected, at most one in flight at a time.                                                                                                             |
| `highlight.ts`                                                                                                                                                                                                                                                                                                                                  | Syntax highlighting: registered languages and file-name matching, and diff rows with line numbers.                                                                                                                                                                  |
| `diff.ts`                                                                                                                                                                                                                                                                                                                                       | Diff line counts, changed files' and folders' statuses, each folder's deleted files and folders, and the file tree's entries.                                                                                                                                       |
| `tabs.ts`, `drag.ts`                                                                                                                                                                                                                                                                                                                            | The tab layout as one value: tabs, groups, splits, and the operations on them (open, close, move, split by edge drop, sizes), and the drop zone of a pointer; the data types a drag carries.                                                                        |
| `id.ts`                                                                                                                                                                                                                                                                                                                                         | The random IDs the page gives the sessions and prompts it creates.                                                                                                                                                                                                  |
| `toolInput.ts`                                                                                                                                                                                                                                                                                                                                  | Readers of tool calls: label, subject, `AskUserQuestion` questions, and JSON input.                                                                                                                                                                                 |
| `App.tsx`, `Panels.tsx`, `Sidebar.tsx`, `Menu.tsx`, `SessionView.tsx`, `NewSessionView.tsx`, `Attachments.tsx`, `Workspace.tsx`, `TabArea.tsx`, `TabPicker.tsx`, `FileTree.tsx`, `FileView.tsx`, `Changes.tsx`, `PullRequests.tsx`, `ApprovalRequest.tsx`, `SettingsFields.tsx`, `HarnessIcon.tsx`, `Markdown.tsx`, `Usage.tsx`, `Composer.tsx` | UI components. `Layout` in `App.tsx`, through `createPanels`, owns which view the left panel shows and the right panel's visibility (wide layout), the panel widths, the open drawer (narrow layout, `< 768 px`), and file view word wrap for the life of the page. |

### Connection and reload

- **Reconnect:** Reopens `/events` one second after a drop, or immediately when
  the page becomes visible while disconnected. An `/rpc` that cannot reach `ox`,
  or that `ox` answers with `503`, drops the connection like a stream error; any
  other failed `/rpc` fails only its own request. Stream errors show while
  reconnecting; if `ox` refuses the stream, the page asks for a reload.
- **Stream-scoped reload:** Each stream's reload sends its requests (and
  1-second retries on failure) only on that stream and stops when it drops.
  Reload errors show as the page error until answered, and only the current
  stream's reload marks the page caught up.
- **Shown session:** The page loads the snapshot of the session it shows and no
  other, and drops a session's snapshot when it shows another. Its `session/get`
  repeats each second until answered, the page shows another session, or the
  stream drops; each failure shows in that session's view.
- **Early status:** A session's state comes from `workspace/list`,
  `session/created`, and `state`/`parked` updates, so it renders before the
  session's snapshot loads. After a reconnect, each session waits for its own
  snapshot before allowing another send or settings change.

### Session control, drafts, and optimistic state

- **Session control:** Outlives the session's view and reconnects. Owns composer
  text and attached images, each pending approval's unsent answers, expanded
  folders, the tab layout (tabs, groups, splits, and their sizes), and in-flight
  requests (creation, sends, configuration, interrupts, approvals, and their
  errors).
  - Applies actions optimistically until `oxd` answers: a sent prompt clears the
    composer and shows pending under the page's ID; Stop hides; an approval
    being answered disappears and returns with its answers if refused. A refusal
    reverts to `oxd`'s state with the error.
  - A creation, send, settings change, and Stop exclude one another: the control
    holds one in flight, so `oxd` receives them in the order the user made them.
    Settings changes send a patch to
    [`session/configure`](protocol.md#sessionconfigure), show requested values
    with spinners on changed fields, and disable Send until settled.
  - Remembers the last prompt sent so a prompt refused or dropped before Claude
    took it returns (with its images) to the sending page's composer ahead of
    anything typed since.
- **List actions:** The provider tracks at most one in-flight delete, remove,
  archive, unarchive, pin, or unpin per session or workspace and applies it
  optimistically (including descendants on archive/unarchive). Available menu
  actions follow `oxd`'s store.
- **Workspace drafts:** One draft per workspace; its ID and composer carry over
  to the created session, sending submitted text once. If the create reply is
  lost, the page recognizes the session after reconnect, restores the composer,
  and lets the user decide when to send. A failed creation in another view links
  back to the draft.

### Tab area and right panel

- **Tab layout:** `SessionControl` owns one `Layout` value (`tabs.ts`): groups
  of tabs in splits, the focused group, and each split's sizes. The chat tab is
  in every layout and is never closed; a tab is in one group; an emptied group
  is removed. The tab area reads it; operations return a new layout. Dragging is
  HTML5 drag and drop onto a group's strip, middle, or edge; the drop zone under
  the pointer is the tab area's own signal, cleared when the drag ends.
- **Chat tab:** Its view stays mounted while another tab of its group shows, so
  the transcript keeps its scroll position. The tab is marked while hidden and
  its chat holds an error, a notice, or a waiting approval. File and Changes
  tabs mount while active. The narrow layout shows the focused group's active
  tab under a bar with a tab picker, and no splits.
- **Workspace:** Keyed by selection, it creates the selection's listing and
  shows the tab area with the right panel, which lists the file tree.
- **File tree:** Lists the selected session's directory (or draft's workspace)
  and each expanded folder present in its parent's latest listing via
  [`workspace/list_folder`](protocol.md#workspacelist_folder). Polls on mount
  and once per second while visible and connected, one request in flight per
  folder. Each folder's entries are its disk listing merged with the deleted
  files and folders the changes listing records beneath it; a deleted folder is
  never listed from disk. A file row can be dragged into the tab area.
  Right-clicking a row opens its menu (`Menu.tsx`, shared with the session
  list), which copies the row's path on the page and reveals it through
  [`workspace/reveal`](protocol.md#workspacereveal), named for the `os`
  [`harness/list`](protocol.md#harnesslist) reports.
- **File viewer:** Reads a file tab's file via
  [`workspace/read_file`](protocol.md#workspaceread_file) on the same 1-second
  clock, keyed by selection and path so rendered text always matches the file.
- **Changes:** While the selection shows, it polls
  [`workspace/list_changes`](protocol.md#workspacelist_changes) once per
  selection on the same 1-second clock, for the tree's top row, counts, colors,
  and deleted rows, the Changes tab's counts, and the Changes view.
