# Ox architecture

Ox builds four binaries into `bin/`:

- **`oxd`**: the daemon. It owns workspaces, sessions, persistence, and harness
  processes, and serves the [protocol](protocol.md) over a Unix socket.
- **`ox`**: the HTTP server that embeds the [web UI](#web-ui) and relays each
  browser tab to `oxd`.
- **`ox-mcp`**: the stdio MCP forwarder `oxd` gives each harness so it can reach
  Ox's inter-session tools.
- **`ur`**: Ox's built-in OpenRouter harness, which `oxd` runs for each running
  Ur session.

On macOS, `make mac` also builds **Ox.app** into `macos/build/`, a
[native client](#macos-app) of `oxd`.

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
  github["internal/github"]
  agent["internal/agent"]

  oxd --> paths
  oxd --> config
  oxd --> store
  oxd --> children
  oxd --> claude
  oxd --> fake
  oxd --> ur
  oxd --> server
  oxd --> github
  oxd --> agent
  config --> agent
  store --> agent
  claude --> agent
  claude --> process
  claude --> children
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
| `paths`      | Resolving Ox's [file locations](../README.md#files); `cmd/ox` uses it for the socket and config.                                                                                                                        |
| `config`     | Writing the built-in default to a missing config file, loading each harness's models and efforts, the defaults, and the titling model, and validating settings against them.                                            |
| `server`     | Client and MCP connections, each session's goroutine and agent, method dispatch, and error codes. Each connection writes through its own queue so sessions never wait on a client.                                      |
| `store`      | SQLite database of workspaces, sessions, `children`, `creators`, `worktrees`, `archived`, `pinned`, `titles`, session events, and images, held exclusively through an adjacent lock file from open to close.            |
| `jsonrpc`    | Request validation and the response and notification types.                                                                                                                                                             |
| `agent`      | The `Agent` interface, `Start` and one-shot `Ask` functions, prompt and config checks, options, and shared updates, snapshots, settings, and errors.                                                                    |
| `children`   | The set of child processes `oxd` waits for on shutdown and kills on a second stop signal. A process joins on start and leaves once reaped; none can start after the set is killed.                                      |
| `process`    | A harness process on pipes `oxd` owns: each stdout line delivered as an event without blocking the reader, stderr logged with its tail kept, and the exit delivered after the last line.                                |
| `claude`     | The Claude Code harness: launching and initializing `claude`, its stream-json wire format, and its `Agent` state machine.                                                                                               |
| `ur`         | Ur's harness in `oxd`: starting `ur` and adapting its reports to an `Agent`, and running `ur -ask`.                                                                                                                     |
| `ur/wire`    | The line protocol between `oxd` and `ur`: commands on `ur`'s stdin and events on its stdout.                                                                                                                            |
| `ur/engine`  | The `ur` program: streaming chat completions, shell command execution, and JSONL conversation persistence.                                                                                                              |
| `fake`       | In-process echo harness used by tests, and scene player for the README's screenshots.                                                                                                                                   |
| `github`     | Reading the gh CLI's github.com accounts and their open pull requests through GitHub's GraphQL API, answering with the [latest fetch](protocol.md#githublist_pull_requests).                                            |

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

The [protocol](protocol.md#workspaces-and-sessions) states the session
lifecycle. Its owners:

- **Startup:** `oxd` loads stored workspaces and sessions, all parked.
- **Resume tokens:** The session goroutine holds the harness's conversation
  token, saves it on `OnResumable`, and passes it on later starts.
- **Persistence order:** Workspace and session membership changes are stored
  before they are applied in memory. Each conversation event is stored as it
  arrives.
- **Input acceptance:** The agent owns every untaken input (user prompts and
  messages) with its ID, text, and attribution until taken or dropped. The
  session hands inputs to the agent as they arrive, starting a parked session
  first.
- **Inter-session reads and messages:** `send_message` posts to the recipient's
  goroutine, `list_sessions` captures each entry on its owning goroutine, and
  `read_session` reads the target's snapshot and history on its goroutine.
- **Parking:** The session arms its park timer whenever the agent is `Parkable`
  and stops it when it ceases to be `Parkable`. Firing the timer stops the agent
  at once while its process exits in the background.

### Archiving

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

**Auto-archive.** A `Server` goroutine started by `New` sweeps for idle families
under `Server.mu` and posts an archive to each one's top-level session in turn.
That archive runs the hold walk above and checks the family is still idle in the
critical section that sets the flags, so a pin, prompt, or unarchive since the
sweep wins. `Close` stops the sweep before it ends the sessions.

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
member session's updates are broadcast, so the page first hears of a child in
`session/created`, which carries its state with its first message.

A session belongs to its builder until its goroutine starts. Because children
are created only on the parent's goroutine, none can appear during destroy.

**Started sessions (`create_top_level_session`):** The call goroutine posts once
to the caller's goroutine to check the caller and resolve the settings, then
creates the session through `createTopLevel`, which stores, launches, and hands
it its first message off the lock and publishes it only once it holds the
message, as for a child. The session's `creator`, stored in a `creators` row
with its session row, is fixed at creation; the row cascades with either
session.

**Turn reports:** A session reports to at most one recipient, which
`session.reportsTo` derives from its `child` parent or its `creator`. Its
untaken reports are guarded by `Server.mu` beside its published state. The
session's goroutine owns the `tool_use` IDs of the turn's latest step and of the
`send_message` calls to the recipient that the recipient accepted; an accepted
call posts its ID to the session and answers from there, so the mark precedes
the call's `tool_result`. Every writer of a fact that decides delivery calls
`familyChangedLocked` in the same critical section, which posts a delivery to
the recipient when `readyLocked` holds. The delivery runs on the recipient's
goroutine, checks `readyLocked` again and takes the reports in one critical
section, and hands them to the agent after releasing the lock. The
[protocol](protocol.md#session-reports) states what a report holds and when it
is delivered.

### Worktrees

A top-level session created with `worktree` stores its worktree root in a
`worktrees` row written with its session row and fixed at creation. Ownership
comes from that row, so changing the configured worktrees directory leaves
existing worktrees owned. Branch, `HEAD`, cleanliness, and registration are read
live via `server/worktree.go`.

**Creation (git never runs under `Server.mu`):** `session/create` and
`create_top_level_session` both go through `Server.createTopLevel`.

1. Under `Server.mu`, run normal creation checks and register in
   `Server.creations`, as every admitted creation does.
2. Without the lock, with `worktree`, create the git worktree.
3. Without the lock, for a session another session started, store it, launch its
   harness, and hand it its first message.
4. Under `Server.mu`, refuse if shutting down or the workspace is gone, return
   the existing session if the same ID appeared meanwhile, or publish the
   session, storing it first when step 3 did not.

Publication is the sole ownership transfer from the request to the session; any
other outcome stops a launched agent, deletes its row, and removes the worktree
and branch before replying. `Close` sets the shutdown flag (blocking new
creations), waits for sessions, and then waits for `Server.creations`.

**Ownership:** `Server.worktreeOwnerLocked` maps a physical path to its owning
worktree session, which `workspace/create` and `create_session` consult.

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

`Agent.Reaped` closes once every process the agent started has exited (Claude
reaped by its reader; `ur` reaped by its reader, which then kills the process
groups of the commands `ur` reported started and not ended). Every dropped agent
passes through `session.parked`, which appends its `Reaped` channel to
`session.exiting` and prunes closed ones.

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
- **Permissions:** The agent applies Ox's
  [permission mode](protocol.md#approval-lifecycle) to each `can_use_tool`
  request, deciding `Bash` and `Monitor` commands in `auto` with
  `agent.AutoRuns`. Claude reports `requires_action` before every request, so
  the agent ignores it and reports `requires_action` itself when it publishes an
  approval. A permission mode change needs no control request.
- **Parking:** `Parkable` is derived from phase, state, pending approvals, and
  [Claude's reports of background work](harnesses/claude-code.md#8-background-work-and-schedules),
  as the [parking rule](protocol.md#workspaces-and-sessions) states.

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
  message, never written to the conversation file.
- Starts the forwarder `oxd` names and offers the tools its `tools/list` returns
  beside `shell` and `view_image`, matching each Ox tool's answer by request ID.
- Validates each shell call's arguments once, so the transcript, approval card,
  and executed command share one value, and runs it inside its own process
  group.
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

## macOS app

Ox.app in `macos/` is a Swift package of two targets. `OxKit` imports only
Foundation, Observation, and Synchronization and holds the wire types, the
connection, the store, the sidebar tree, the new-session form, the transcript,
the approval drafts, Markdown chunking, and the rule for when the transcript
keeps to its bottom. `Ox` is the SwiftUI app: its views, flags, window snapshot,
and notifications. AppKit, ScreenCaptureKit, and UserNotifications appear only
in `OxApp.swift`, `Snapshot.swift`, `Notifier.swift`, and `ComposerView.swift`,
which reads an input method's marked text from the editor.

### One ordered stream

The app applies oxd's lines in the order oxd sent them, on the main actor, with
nothing asynchronous between a reply and the line after it. That order is what
lets the app rely on the snapshot rules of
[`session/get`](protocol.md#sessionget) and
[`workspace/list`](protocol.md#workspacelist). Membership, archive, and pin
events are queued under `Server.mu` with the listing, so the same rule holds for
them.

- **`Connection`** owns the socket and a reader thread. The reader splits each
  read into lines and decodes them, replies included, into `Inbound` values, and
  hands the read's values over as one batch. `send` records each request's reply
  kind before writing it, so the reader decodes `workspace/list` into a
  `Listing`, `harness/list` into a `Catalog`, and `session/get` into a
  `Transcript` off the main thread. The socket has `SO_NOSIGPIPE`; a failed
  write shuts it down, and the reader then delivers `.closed`.
- **`Store`** is `@MainActor @Observable` and owns everything the views show:
  the link, the listing, the catalog, the selection, the transcript load, each
  session's chat, the new-session sheet, the sidebar actions in flight, the
  workspaces whose archived sessions show, the alert, and the confirmation
  waiting on the user. All of it is in memory and ends with the app. Each batch
  reaches `Store.apply` through `DispatchQueue.main`, which is FIFO. A batch
  from a connection that is no longer the store's is ignored. A `workspace/list`
  reply replaces the listing, and a `harness/list` reply the catalog. While
  `session/get` is pending, the selected session's updates are dropped; a reply
  whose ID is not the pending request is ignored.
- **Reconnect.** After a failed dial or `.closed`, the store dials again after a
  second. Each new connection reissues `workspace/list`, `harness/list`, with a
  selection `session/get`, and with the sheet still waiting on it
  `workspace/get`; the previous transcript stays shown until the reply replaces
  it.

### Sidebar and transcript

`sidebarTree` orders a workspace's unarchived sessions as the web UI's session
list does, from oxd's order. A workspace in `Store.showArchived` shows its
archived sessions in place, and the targets of a delete or workspace removal in
flight are left out. `Store.collapsed` holds the sessions whose children the
sidebar hides, and `sidebarOrder` lists the shown sessions from top to bottom
for Previous and Next Session. `Transcript` is built by one reducer from both
the `session/get` history and the live stream, so both give the same rows. A row
is the unit the view lays out lazily: a prompt or reply is one row per Markdown
chunk, split where a chunk parses on its own as it does within the whole text.
Closed chunks are parsed once; the open reply's tail is parsed as it renders. A
turn's reasoning and tool calls fold into one work row, timed from the updates'
`time`, which holds the turn's items and, once the turn ends, its final reply.

### Chat

`Store.chats` holds one `Chat` per session the user has acted on: its draft, its
outgoing prompt, its one request in flight, and that request's error. It lasts
for the app's life and ends with `session/destroyed`. The store sends only on
the user's Send, Return, Stop, settings change, or Create.

- **One request per session.** `ChatRequest` is a send, a configuration, or a
  Stop, so the three exclude one another and oxd takes them in the order the
  user made them. A configuration's patch lives in its request, and the shown
  settings are the transcript's, from `session/get` and `session/configured`,
  with that patch laid over them. A reply settles the request whose ID it
  carries; `.closed` fails every request in flight with `lost connection to
  oxd`.
- **Outgoing prompt.** Send moves the draft into `outgoing` under a message ID
  the app chooses, and the transcript shows it as pending. A `prompt` update
  with that ID ends it, and a `prompt_cancelled` update, a refusal, or a lost
  connection returns its text ahead of the draft. The store applies these
  updates to the chat of every session, selected or not. A send's success reply,
  and a `session/get` reply while no request is in flight, reconcile the
  outgoing prompt with the transcript: queued keeps it, taken ends it, and
  absent returns it.
- **Availability.** Send, Stop, and settings need the link up, the session's
  transcript live, the session unarchived, and no request in flight. Send also
  needs an empty queue, Stop a running or waiting session, and settings an idle,
  background, or parked one.

`Store.newSession` exists exactly while the sheet is open. It holds the form,
the session ID the creation sends, whether the workspace is in a repository, and
the phase: editing, with the last creation's error, or creating, with the
request and the selection when it was sent. The form changes only through
`editNewSession`, which does nothing while creating, and the model only through
`NewSessionForm.choose`, which keeps the effort valid for it. A new workspace
takes a new session ID and a new [`workspace/get`](protocol.md#workspaceget); an
answer about the old one no longer matches and is ignored. `create` sends a
worktree only when the user chose one and oxd reported a repository.

The creation is two requests, `session/create` and then `session/send`. On
success the text becomes the new session's outgoing prompt in its chat, sent as
any prompt is, and the session is selected if the selection has not changed.
`"existing":true`, or a lost reply followed by a listing or `session/created`
that holds the sheet's session ID, closes the sheet and opens the session with
the text unsent and an error asking the user to review its settings. A refusal
or a lost connection keeps the sheet with the error. `workspace/removed` for the
sheet's workspace closes it.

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
- **`answering`** maps an approval to its `session/approve` request in flight,
  and `Store.waiting` is the live transcript's approvals without them. A refusal
  removes the entry, so the approval returns with its draft and the error shows
  in the chat. A success leaves it until the approval ends, so the approval
  stays hidden whether `approval_answered` arrives before or after the reply.
  `.closed` clears every entry, and the reload shows which approvals are still
  pending. Several approvals are answered at once; each has its own request.

### Menu commands

The Session menu and the buttons read the same rules in `Store`: `canSend`,
`canStop`, `settingMenus` (choices, current value, and whether each setting can
change), `front` (the top waiting approval), `canAllow` and `canDeny` with
`allow` and `deny`, and `canSelectNext` and `canSelectPrevious`. Deny also
declines a question form. The menu acts on the selected session.

The context menus, the Session and File menus, the toolbar, and the detail's
Unarchive button read the sidebar rules in `Store`. Each needs the link up and
its target without an action in flight: `canArchive` (the session and every
session beneath it idle, background, or parked), `canUnarchive` (its parent not
archived), `canPin` (top-level), `canDestroy` (no child sessions),
`canRemoveWorkspace` (no sessions, archived ones included), and
`canAddWorkspace`. `canNewSession` needs the catalog and a workspace, and
`canCreate` an editing sheet with text and a known repository. `Store.actions`
maps each sidebar request in flight to its target; only its reply or `.closed`
removes it. A refusal or `.closed` raises the alert. Delete and Remove Workspace
set `Store.confirmation`, and `confirm` checks the rule again before it sends.

### Notifications

`Store` decides each notice, and a `Notifier` shows it: `AppNotifier` posts a
macOS notification and bounces the Dock icon while the app is in the background.
An `approval` update that arrives while the app runs, for an unarchived session
in the listing, posts one, unless the session is selected and the app is
frontmost. Approvals pending at launch or after a reconnect post nothing, and
each approval posts once. An approval that ends withdraws its notification, and
a click selects its session. The first notice asks macOS for authorization, and
every notice waits for that answer; a notice whose approval ends first is
dropped. Without an app bundle, and under `--snapshot`, `AppNotifier` does
nothing.
