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
    Methods, fields, error strings, and other details of the protocol, which
    docs/dev/protocol.md and docs/dev/mcp-tools.md cover.
  - >-
    How each harness behaves, which docs/dev/harnesses/ covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Ox architecture

`oxd` owns the sessions. A client can disconnect and a harness process can exit
without ending the session either was using.

## Processes

```mermaid
flowchart LR
  mac[Mac app] -->|Unix socket| daemon[oxd]
  iphone[Paired iPhone app] -->|TLS| daemon
  daemon --> db[(SQLite)]
  daemon -->|stdio| harness[Claude Code, Pi, or agy]
  harness -->|MCP| forwarder[ox-mcp]
  forwarder -->|Unix socket| daemon
```

`oxd` serves the [daemon protocol](protocol.md) and drives a harness process in
each running session's directory. `ox-mcp` gives the harness access to Ox's
tools on behalf of its session. A model can ask Ox to start another session; the
daemon owns that session and its processes.

On startup, Ox.app dials the default socket and starts its bundled `oxd` if
nothing answers. With an explicit `--socket`, the app only connects. The daemon
outlives Ox.app. Its menu bar item stops the daemon and its sessions.

## State owners

| Owner              | Responsibility                                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server             | Workspace and family membership, the listing shared by clients, pending reports between sessions, pairing, and connections.                                       |
| Session            | Its conversation history and read position, settings, pause, input awaiting handoff, harness lifetime, shell commands, and approvals for Ox tools.                |
| Harness adapter    | The running conversation: native approvals, input handed to the harness but not yet taken, and events that establish when a turn or an interruption has finished. |
| Process supervisor | A shell process group, its pipes, and confirmation that cleanup is complete.                                                                                      |
| Store              | Durable records for a single `oxd`. The harness keeps its own resumable conversation.                                                                             |

A request carries the change, not the client's copy of the state. The owner
applies it and queues the response with its updates. A client can load a
snapshot and apply subsequent updates without missing a change or applying it
twice. The server orders changes to the listing across sessions; slow harness
starts and Git operations leave unrelated sessions free to work.

## Sessions

One goroutine owns each session. Other components post work to it; harness
readers, timers, and process supervisors report events instead of changing
session state. The adapter presents every harness through the same interface. It
publishes session updates in one form and preserves native tool payloads.

Acceptance by Ox, handoff to a harness, and uptake by the harness are distinct.
Ox tracks each input separately while the adapter delivers waiting inputs
together at its harness's next opportunity. Pi's extension synchronizes delivery
with the end of an assistant step without changing standalone Pi settings. The
session can keep follow-ups editable until handoff or reserve a replacement for
the interrupted turn. Only the harness can confirm interruption and uptake. A
parked session retains its identity, settings, and history; direct input starts
a new harness process. A user pause survives parking and prevents machine input
from restarting the work.

### Children and reports

A parent owns the creation of its children. The child decides where its reply
goes from the inputs its turn actually took. Child reports cross back as
messages, so the child does not wait for its parent to become idle. The server
holds reports for eligible recipients; the receiving session takes them when it
is ready. A separate top-level session has no reporting parent. See
[Session reports](mcp-tools.md#session-reports) for the delivery contract.

### Session directories

A session's harness runs in its launch directory, fixed at creation, because the
harness bakes it into its process, prompt, and resume state. The session's
directory, where Ox runs its shell commands, scopes Auto, and reads files and
changes, starts there and changes with `set_directory`. The session's goroutine
owns it; a move updates the store, the running harness's Auto scope, and every
client. Agents make and remove their own checkouts, such as Git worktrees or jj
workspaces; Ox never changes a directory's contents.

Archive and deletion act on a family. The parent holds membership stable while
the family stops. Synchronous waits between session owners run only from
ancestor to descendant.

## Agents

Each adapter translates its harness's inputs, settings, approvals, and output
into session operations. The caller's session applies its permission mode to
every **Ox** tool; the adapter handles the harness's **native** tool requests.
An Ox approval belongs to the turn that requested it. Stop withdraws the
approval, and the adapter coordinates the reply with interruption so the harness
cannot mistake it for permission to continue.

Every harness runs shell commands through Ox. The session owns each command
independently of its harness: parking can stop the harness while a command runs,
and completion can start a new turn. On shutdown `oxd` stops its harnesses and
shell commands and waits for cleanup and for committed deletes to finish; a
forced quit signals remaining processes before exit.

### The Claude agent

The adapter drives
[Claude Code's stream-json interface](harnesses/claude-code.md). Claude's own
shell, delegation, worktree, and plan-mode tools are disabled so those
operations stay under Ox's control: an agent that makes a checkout moves there
with `set_directory`. The generated plugin makes installed Ox skills
discoverable. Claude's native background tasks and schedules keep a session from
parking; a schedule inferred from a tool call remains pending until a hook
reports the schedule list.

### The Pi agent

The adapter drives [Pi's RPC interface](harnesses/pi.md). Ox's extension
connects Pi to the MCP tools, provides agent questions, and forwards tool calls
to the adapter for routing. It also forwards the `pi-subscription-usage`
package's status events as a status entry, which the adapter publishes as
subscription usage. The session file is Pi's resume token; the adapter forks the
conversation when necessary to run it in the session's directory.

### The Antigravity agent

The adapter drives [`agy acp`](harnesses/antigravity.md) through the shared ACP
client, one process per session. Ox's custom agent leaves `agy` only its file
and web search tools. The adapter holds the permission request for Ox's
`AskUserQuestion` tool until the user answers.

Each process gets an empty private `TMPDIR`, removed when it exits, and Ox's
skills directory as a workspace root. The appended instructions list the skills.
The ACP session ID is the resume token. `/clear` starts a new ACP session.
Subscription usage comes from `agy usage --json` after each turn.
