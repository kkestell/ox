---
covers: >-
  The processes Ox runs and how they connect, the components of `oxd` and the
  boundaries between them, who owns each piece of state, and the rules that
  hold across components.
does_not_belong:
  - >-
    How one component works inside: its functions, fields, lock steps, phase
    tables, and state machines. A sentence that rewriting that component
    behind the same interfaces would make false belongs in the code.
  - >-
    Constants, limits, timeouts, and thresholds the code holds.
  - >-
    Measurements and benchmark figures.
  - >-
    Lists of packages, files, or modules that only name the code.
  - >-
    The web client's modules, routes, layouts, and UI behavior, which
    docs/dev/web-client.md covers.
  - >-
    Methods, fields, error strings, and other details of the protocol, which
    docs/dev/protocol.md covers.
  - >-
    How Claude Code and Pi behave, which docs/dev/harnesses/ covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Ox architecture

## Processes

Ox is four programs:

- **`oxd`**, the daemon, owns workspaces, sessions, their history, and the
  harness processes, and serves the [protocol](protocol.md) on a Unix socket
  and, for paired clients on other devices, a TLS port.
- **`ox`** serves the [web client](web-client.md) and [relays](#web-relay) each
  browser page to `oxd`.
- **`ur`** is Ox's own OpenRouter harness. `oxd` runs one for each running Ur
  session.
- **`ox-mcp`** connects a harness's MCP client to `oxd`, so a session's model
  can reach Ox's tools for working with other sessions.

```mermaid
flowchart LR
  browser["Web client (browser)"]
  relay["ox (web relay)"]
  oxd["oxd (daemon)"]
  db[("SQLite (ox.db)")]
  claude["Claude Code (claude -p)"]
  oxmcp["ox-mcp (stdio forwarder)"]
  ur["ur (OpenRouter)"]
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

`oxd` waits at shutdown until its sessions have stopped and every process it
started has exited; a second stop signal ends them at once. Installed with `make
install`, it also shows the menu bar item, whose Quit stops `ox` and `oxd`.

## Components of `oxd`

The server and the harnesses meet at one interface, `agent.Agent`: the server
drives sessions and serves clients without knowing which harness runs them, and
each harness adapts its program to that interface. Every session update the
server records and broadcasts is one type, `agent.Update`, whatever the harness;
harness payloads, such as a tool call's input, pass through the server
untouched.

| Package                      | Owns                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `server`                     | Client and MCP connections, each session's goroutine and agent, the protocol's methods and errors, children, reports, and worktrees.       |
| `agent`                      | The `Agent` interface and what the harnesses share: tracking inputs and state (`Tracker`), approvals (`Approvals`), updates, and settings. |
| `claude`, `ur`, `pi`, `fake` | One harness each, adapting it to `Agent`. `ur` holds the adapter; the `ur` program is `ur/engine`, and `ur/wire` is the protocol between.  |
| `process`, `children`        | A harness process on pipes `oxd` owns, and the set of processes `oxd` waits for at shutdown.                                               |
| `autocheck`                  | How each permission mode routes a tool call, [Auto's shell rules](shell-rules.md), and the decision model client.                          |
| `store`                      | The SQLite database, held exclusively by one `oxd`.                                                                                        |
| `config`, `skills`, `paths`  | The [configuration](../configuration.md), the installed skills, and Ox's [file locations](../storage.md).                                  |
| `pairing`, `openrouter`      | The [pairing](protocol.md#pairing) of remote clients, and the OpenRouter API key's source.                                                 |

## Managed shell commands

All three harnesses reach the same shell through Ox's MCP server. The session
owns permission decisions, the command inventory, and delivery of completions as
machine input. Stop withdraws a pending shell approval at once. The agent tells
its session when to answer the call, so ending it cannot let the harness take
input that Stop is dropping.

A separate supervisor owns each process group, its pipes and bounded output. It
can signal successful cleanup without calling back into a session held for
archive or deletion. Families wait for that cleanup before retiring a worktree.
Parking retires only the harness.

## State owners

A session's state is owned by its goroutine. Every request that reads or changes
it posts an operation there, and its response is queued from there, so a
response lands after every update it reflects and before every update it does
not.

| Owner                        | Owns                                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session goroutine            | The session's settings and pending model and effort change, resume token, history and read position, running agent and park timer, managed shell commands and approvals, inputs not yet handed to the agent, and notices owed. |
| The agent                    | Inputs the harness has accepted but not taken, and the harness's native approval requests. The harness reports when each is taken, answered or dropped.                                                                        |
| `Server.mu`                  | Which workspaces and sessions exist, their archived, pinned and paused flags, each session's published state and phase, untaken reports, and the shutdown flag.                                                                |
| `Server.connsMu`, after `mu` | The open connections and the pairing in force, so no remote connection outlives the pairing that admitted it.                                                                                                                  |
| `worktreeGit`                | Ox's worktree Git operations, process-wide, so two `git worktree add`s never overlap. A session acquires a finished worktree without this lock. Never held with `Server.mu`.                                                   |

Changes to membership and archive state, and `workspace/list`, queue their
messages under `Server.mu`, so every connection sees them in one order.
`Server.mu` is never held while launching a harness, running git, or handing
input to an agent. Pin, unpin, and rename change only state under the lock, and
answer without posting to a goroutine.

A request carries only what the user changed, and the owner applies it to the
current state. A change to membership is stored before it is applied in memory.
Each conversation event is stored as it arrives, and its row's ID is its history
position.

### Waits between sessions

Synchronous waits between session goroutines run from ancestor to descendant
only, so they cannot form a cycle:

```mermaid
flowchart TD
  ancestor["Ancestor session goroutine"]
  descendant["Descendant session goroutine"]
  helper["Spawned goroutine"]

  ancestor -- "Synchronous post (archive hold)" --> descendant
  descendant -- "Async ping (state change, park, send_message)" --> helper
  helper -- "Post delivery / operation" --> ancestor
```

A descendant reaches an ancestor only through a goroutine of its own, as when it
reports a turn or sends a drop notice.

## Sessions

The [protocol](protocol.md#workspaces-and-sessions) states the session lifecycle
as clients see it.

**Phase.** A session is parked, running with an agent, being deleted, or ended.
It is built parked, and `oxd` loads every stored session parked at startup. The
session's goroutine is the one writer of its phase, under `Server.mu`.

**Parking.** The session arms its park timer when its agent is parkable and the
session holds no input or pending shell permission. Otherwise the timer is off.
The timer stops the agent at once while its process exits in the background.

**Input.** The server classifies each user prompt before creating a session or
delivering it: a built-in command becomes a typed command for the harness, and a
skill invocation is expanded from the installed skill, keeping the prompt's text
for history. Messages and reports between sessions are not classified. The
session starts a parked agent for direct input and holds input behind a pending
configuration. Its owner keeps editable user follow-ups separately in memory,
handing off only the oldest when the foreground turn has ended, configuration is
settled, and the agent has no untaken input. Direct input need not wait behind
these later tasks. For Stop and send the session reserves the replacement on its
current process. The harness acknowledges interruption; neither a result nor the
exit of a shell command determines handoff. After each operation or harness
event, the session releases an acknowledged replacement to the same live harness
once configuration is settled, then held input, then an eligible follow-up. An
accepted replacement releases the pause at handoff. Stop or process exit
discards an unhanded replacement.

**Pause.** The session's goroutine owns its stored pause. The harness reports
how a turn ended; the owner records whether Ox targeted that turn with Stop,
until the result or the interrupt's acknowledgement. Every input from another
session or an Ox event goes through message acceptance or report delivery.
Neither wakes a paused session. Direct messages are refused. The session offers
owed notices after releasing input, so a resuming prompt or replacement goes
first. An earlier turn's shell completion is still owed if Stop cancels it
before uptake; the stopped turn's own completions are discarded.

**Unread.** A session's read position moves only forward. One method decides
whether a session is unread, and every change to its read position or latest
turn end that marked it unread announces the change in the critical section that
made it. A turn's notify flag, set by a user prompt or `notify_user` and cleared
by the turn's end, decides whether a successful result is quiet. The session's
goroutine decides whether a turn end marks the session unread and records that
decision with the history event. A child turn directed only to its parent leaves
any earlier unread reply unread.

**Archive and destroy.** Both act on a whole family from the target's goroutine.
A hold posts to each descendant, ancestor before children, so no child can be
created under a held parent, and each member reports whether it is free. When
any member is busy or the worktree holds work its removal would lose, the hold
releases every member unchanged. Otherwise each member stops its agent, and the
removal of a top-level session's worktree waits off the session goroutines until
every process the family started has been reaped (`Agent.Reaped`). The family
stays held until removal ends, so no member starts in a folder being removed.
Destroy then deletes the family deepest first; a failure parks every member and
leaves it listed.

### Children and reports

A child is created only on its parent's goroutine, so none can appear while its
parent's family is held. The child's row is stored and its harness launched
outside `Server.mu`, then the child is published into membership with its first
message, and its goroutine starts. A failure before publication stops the agent
and deletes the row, so clients first hear of a child in `session/created`.

A child's goroutine decides who a turn's reply is for from every input the
harness took during the turn. A parent receives replies to session-only input
and a notice for mixed input, but no automatic report for user-only input. A
top-level session reports to none, even one another session started. A session's
untaken reports live under `Server.mu` beside its published state, and every
writer of a fact that decides delivery checks, in the same critical section,
whether the recipient is ready, and if so posts it a delivery. The delivery
checks again on the recipient's goroutine and takes the reports. The
[protocol](protocol.md#session-reports) states what a report holds and when it
is delivered.

### Worktrees

A top-level session created with `worktree` stores its worktree's root with its
session row, fixed at creation, and that row decides which sessions' folders Ox
owns. Branch, `HEAD`, and cleanliness are read from git when needed.

The worktree is made when the session first starts. Archive records its branch
before removing the folder; unarchive restores the worktree before publishing
any change to the family's archive flags. Harness startup and the file methods
acquire the directory through the same rule on the session's goroutine, which
refuses archived sessions and restores a missing worktree if needed.

## Agents

An `Agent` runs one harness instance, driven by its session's goroutine, which
calls its methods and passes it each event from its `Events` channel. A
harness's own goroutines only read its process, fire its timers, and do its
turn's I/O, and report through `Events`; the agent publishes updates during the
goroutine's calls. `Start` returns at once with the agent starting and fails
only when the harness cannot launch; a later failure ends the agent with its
reason. `Stop` ends the agent at once, and `Reaped` closes once its processes
have exited.

Every harness shares two pieces of `agent`:

- **`Tracker`** holds the inputs the harness has not taken, publishes their
  lifecycle updates, and derives the published state: an idle harness is
  `running` while any input waits, `background` while background work runs, and
  its own reported state otherwise. The harness decides when each input is
  written, taken, or dropped.
- **`Approvals`** holds the calls waiting on the user or on the decision model.
  A call is one or the other, never both. A judged call runs the decision model
  on a goroutine that reports through `Events`, and is then allowed or asked
  about.

Each harness routes every tool call with `autocheck.Route` under the session's
[permission mode](protocol.md#approval-lifecycle). Each registers Ox's MCP
server, runs the tools the server marks approved without asking, and asks the
user about any other Ox tool.

`oxd` holds the OpenRouter API key, which Ur and the decision model use, in a
Keychain item by default, or in memory from `OPENROUTER_API_KEY` with
`-openrouter-key-env`, as `make run-dev` runs it. It reads the key once at
startup, so any Keychain prompt appears as Ox starts, and passes the key to each
`ur` on a pipe, never in an environment.

### The Claude agent

`oxd` runs one `claude -p` per running Claude session over stream-json, with the
[launch flags](harnesses/claude-code.md#persistent-session) that register
`ox-mcp` and preapprove Ox's tools. At startup, `oxd` writes a Claude plugin
linking the user's [skills directory](../storage.md#ox-files), so Claude's model
can discover the skills; a user's skill invocation reaches Claude already
expanded, and only `/clear` and `/compact` use Claude's own commands.

- **Permissions.** Claude runs in its own manual mode and asks Ox about each
  call it does not already allow with `can_use_tool`; Ox routes the call.
  Claude's native shell is disabled. Its own tools for messaging other sessions,
  subagents, worktrees, and plan mode are disabled, so sessions, their
  directories, and their permission mode stay Ox's.
- **Parking** waits for
  [Claude's background work and schedules](harnesses/claude-code.md#8-background-work-and-schedules)
  to end. A `CronCreate` or `ScheduleWakeup` call, or one in a resumed
  conversation's history, marks that schedules may exist until a Stop hook lists
  them.
- **Resume.** Ox assigns a new conversation its ID and saves the ID Claude
  reports once it is [resumable](harnesses/claude-code.md#session-ids).

### The Ur agent

`oxd` runs one `ur` per running Ur session, in the session's directory, and
drives it with one JSON object per line each way
([`internal/ur/wire`](../../internal/ur/wire/wire.go)): `oxd` writes inputs,
approval answers, interrupts, and settings, and `ur` reports each input it takes
or drops, its state, transcript updates, its resume token, and each interrupt
and configuration it has carried out.

The `ur` program streams each turn from OpenRouter and calls Ox's tools through
the forwarder `oxd` names. It owns its JSONL conversation file, named by its
resume token, and runs `/clear` and `/compact` at turn boundaries. It stops when
its stdin ends, on `SIGTERM`, or when the forwarder exits.

### The Pi agent

`oxd` runs one `pi --mode rpc` per running Pi session, in the session's
directory, over [Pi's RPC protocol](harnesses/pi.md), with Ox's instructions and
Ox's extension, [`internal/pi/ox.js`](../../internal/pi/ox.js), which `oxd`
writes at startup. The instructions list the installed Ox skills the model may
use, by name, description, and path.

- **Tools.** The extension registers Ox's MCP server and `AskUserQuestion`, and
  forwards every tool call to `oxd` as an input dialog titled `ox:tool_call`. It
  decides nothing: `oxd` routes the call and answers the dialog. Dialogs from
  the user's own extensions are declined.
- **Resume.** The resume token is Pi's session file. Ox resumes with `--fork`
  when the file's recorded directory differs from the session's; see
  [Pi's resume behavior](harnesses/pi.md#resume).
- **Startup check.** `oxd` reads Pi's models and thinking levels once at startup
  and applies the [configuration checks](../configuration.md).

### The fake agent

`internal/fake` implements `Agent` in process, for server tests. Its
[test prompts](../../internal/fake/fake.go) drive approvals, background work,
reasoning, usage and context reports, image results, and paced streams.

## Web relay

`ox` embeds the web client's build and serves it on
[`web_address`](../configuration.md), a loopback address, and on
`tailscale_ip`:`tailscale_port` when both are set. It has no sign-in: whoever
reaches a listener drives `oxd`, so it listens only on this Mac and the tailnet.

| Route                                 | Purpose                                                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /events`                         | Opens an `oxd` socket connection for the page, sends its ID as a `connection` event, and relays each line from `oxd` as a Server-Sent Event.                                   |
| `POST /rpc?connection=`               | Writes a JSON-RPC request to that page's connection; its reply arrives on `/events`. Returns `503` when the connection is gone. The body has room for `session/send`'s images. |
| `GET /images/{session_id}/{image_id}` | Fetches an image with [`session/image`](protocol.md#sessionimage) on a connection of its own, keeping image reads off the page's stream.                                       |

`ox` answers only a `Host` of `localhost`, `127.0.0.1`, `[::1]`, the web
address's host, or `tailscale_ip`, refuses a cross-origin `POST`, and forbids
framing, so a page on another origin cannot reach `oxd` through DNS rebinding or
clickjacking. Only a loopback peer may read the pairing code or unpair through
the relay.
