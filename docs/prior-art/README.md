# Prior art for the Ox Rust rewrite

The five most popular maintained open-source projects that run and steer
several coding-agent CLIs from one UI. They were ranked by GitHub stars on
2026-12-14; [shortlist.md](shortlist.md) has the metrics, the selection method,
and the runners-up. Each project has a report written from a clone and
spot-checked against the source. Every report checked at least seven file paths
and five claims, and all of them held.

| Report | Commit read |
| ------ | ----------- |
| [orca.md](orca.md) | `stablyai/orca` `8cb45c4c` |
| [t3code.md](t3code.md) | `pingdotgg/t3code` `f3738bbe` |
| [herdr.md](herdr.md) | `herdrdev/herdr` `fc0f99a5` |
| [aionui.md](aionui.md) | `iOfficeAI/AionUi` `e108b6b5` and `iOfficeAI/AionCore` `503a8719` |
| [cmux.md](cmux.md) | `manaflow-ai/cmux` `a9a87006` |

## Comparison

| | Orca | T3 Code | herdr | AionUi (AionCore) | cmux |
| - | ---- | ------- | ----- | ----------------- | ---- |
| **Process model** | Electron main, a backend utility process with the runtime, a terminal daemon with a Rust PTY host, a relay daemon that keeps agent children alive across app restarts, headless `orcad`, and a cloud relay | One Node server owns agents, Git, terminals, and state; the desktop app spawns it as a child, and the web, desktop, and mobile clients attach | One Rust binary: a detached background server owns all PTYs in one serial `tokio::select!` loop; TUI, CLI, and hook clients connect over local sockets | The Electron shell launches the Rust `aioncore` daemon (Axum) as a child with `--parent-pid`; the daemon owns conversations, agents, and SQLite | Main-thread AppKit app owns terminals and a control socket; a Bun agent-chat sidecar, a Go SSH remote daemon, a separate Rust TUI, and an iOS app sit around it |
| **How the agent is driven** | Native protocol per harness: Claude Agent SDK with streaming input, `codex app-server` JSON-RPC, `pi --mode rpc`, ACP; TUI agents in PTYs with hooks | Native protocol per harness: Claude Agent SDK, Codex app-server JSON-RPC, Pi RPC, ACP, OpenCode HTTP, Cursor SDK; never PTY scraping | Interactive CLI in a PTY only; state from the foreground process, TOML screen-regex manifests, OSC 7501, and hook reports | Claude stream-JSON (persistent process), Codex app-server JSON-RPC, `agy` one process per turn, everything else over ACP (Rust SDK), and a built-in in-process agent | Mac app: CLI in a PTY plus hooks, with a chat view that tails the agent's JSONL transcript; sidecar: Claude stream-JSON, Codex app-server, Pi RPC, ACP |
| **How input reaches a running turn** | Per send: steer (`inject`) or queue; queued messages persisted in the journal and editable; Claude streaming input, Codex `turn/steer`, Pi `streamingBehavior`, ACP by dialect | `message.dispatch` with steer, restart, queue, or defer modes; a capability policy picks one; native steer with receipts, falling back to a queue when declined | Typed into the PTY with a 300 ms text-then-Enter gap; no turn concept; the agent's TUI decides | Claude and Codex only (stdin frame, `turn/steer`); every other harness returns 409 Busy, so the user cancels and re-prompts | Sidecar: Claude extra stdin message, Codex `turn/steer`, Pi `steer`, ACP serialized queue; terminal chat view: bracketed paste |
| **Persistence** | SQLite journal (`agent-session-journal.db`, WAL, single writer) plus revisioned profile SQLite; relayed agent stdout spooled with sequence numbers | Event-sourced SQLite: pure decide, then events, projections, receipts, and outbox in one transaction; 164 migrations; checkpoints as hidden Git refs | Atomic debounced `session.json` layout snapshot; no transcript; 512 events in memory | SQLite rows written as the stream arrives (flushed every 20 chunks); startup recovery of rows left in `work` | App snapshot every 8 s; transcripts read from the agents' own JSONL; sidecar state in memory only |
| **Client transport** | One typed RPC contract (Zod) over Electron IPC/MessagePort, a Unix socket with NDJSON, and WebSocket with E2EE relay; binary framing for terminal bytes | Effect RPC over WebSocket, hundreds of typed methods, a protocol-version gate | bincode-framed TUI protocol with negotiated JSON codecs; NDJSON API for CLI and hooks | REST plus one per-user WebSocket firehose (`{name, data}`) | Unix socket NDJSON (CLI); loopback HTTP and WebSocket (sidecar); length-prefixed JSON RPC over Iroh QUIC (iOS) |
| **Streaming and resync** | Subscribe from a cursor: `snapshot`, `batch`, `reset`; `textAppend` deltas against a shared base; 48 ms client coalescing | Subscribe after a sequence: replay up to 128 events or 1 MiB, otherwise a snapshot; text deltas are not durable | Server-rendered cell patches against a surface revision; a reader past 512 events gets `events_lost` | No sequence numbers or replay; a lagged bus drops frames; clients re-fetch REST on reconnect | iOS: push is a versioned hint and pull is authoritative; `epoch`/`rev` deltas with tombstones |
| **Approvals** | Normalized approval and question journal items; any device answers through one RPC; push notification when no desktop is open | Persisted `RuntimeRequest` objects with a response capability (`live`, `message`, `not_resumable`); any client answers | None; marks the pane `blocked` from screen rules or hooks, and the user answers in the terminal | Transient: oneshot responders in memory; clients rebuild cards from the live agent after a reconnect | Feed panel: blocking hook parked up to 120 s, `{}` on timeout so the agent's TUI takes over; sidecar auto-approves by default |
| **Worktrees** | First-class: locked detached `git worktree add`, trusted setup hooks from `orca.yaml`, host-qualified metadata | First-class per thread, multi-repo, path leases serialize setup and removal, missing worktrees restored | `worktree.create/open/remove` commands; a workspace records worktree membership | None; worktrees are only displayed in the source-control panel | Only through `cmux chief dispatch --worktree`; no lifecycle |
| **Language** | TypeScript (about 5M lines), small Rust and Swift parts | TypeScript with Effect (about 1.7M lines excluding tests) | Rust (about 328K lines) | TypeScript shell (222K) plus Rust core (352K) | Swift (about 2.7M lines), TypeScript sidecar, Go, Rust |

## Ideas worth borrowing

1. **Each session's state has one owner.** herdr runs all state through one
   serial loop that background workers report into
   ([herdr.md §2](herdr.md#2-processes-and-components)). T3 Code's orchestrator
   decides events purely and performs effects after commit
   ([t3code.md §5](t3code.md#5-session-state-and-persistence)). AionCore shows
   the cost of the alternative: state spread across task maps, a mutex-guarded
   struct, and SQLite, patched for races
   ([aionui.md §10](aionui.md#10-notable-ideas-and-weaknesses)). In Rust, the
   counterpart of Ox's goroutine-per-session rule is one actor task per session
   with an mpsc inbox.
2. **Cursor-based subscriptions with a bounded replay window.** T3 Code replays
   up to 128 events or 1 MiB after the client's sequence and sends a snapshot
   past that ([t3code.md §5](t3code.md#5-session-state-and-persistence)). Orca
   emits `snapshot`, `batch`, and `reset` from a journal cursor
   ([orca.md §6](orca.md#6-client-protocol)). Both treat streaming text deltas
   as disposable and the final item as durable. This is the design for an iOS
   client that iOS suspends and resumes.
3. **Harness capabilities declared as data.** T3 Code's adapters declare
   `steerTurn`, interrupt-restart, rollback, and fork capabilities, and its
   orchestration never branches on a provider name
   ([t3code.md §3](t3code.md#3-driving-agents)). Orca puts `steering` and
   `approvalEnforcement` in the definition ([orca.md §3](orca.md#3-driving-agents)).
   AionCore gates both dispatch and UI on `supports_midturn_delivery`
   ([aionui.md §4](aionui.md#4-input-during-a-turn)). A Rust `Harness` trait
   should return a capability struct, and both the daemon and the clients
   should read it.
4. **Native steering with a queue fallback.** Steer through the harness's own
   channel where it has one: Claude streaming input, Codex `turn/steer` with
   `expectedTurnId`, Pi `steer`. Queue persistently where it doesn't, and
   requeue a steer the harness declined or never read
   ([t3code.md §4](t3code.md#4-input-during-a-turn),
   [orca.md §4](orca.md#4-input-during-a-turn),
   [cmux.md §4](cmux.md#4-input-during-a-turn)).
5. **Approvals as persisted session state.** T3 Code's `RuntimeRequest`
   records whether a pending request is still answerable live, by a follow-up
   message, or not at all ([t3code.md §7](t3code.md#7-approvals-and-permissions)).
   Orca journals approvals and questions as items that any device answers
   ([orca.md §7](orca.md#7-approvals-and-permissions)). Either way, a client
   that reconnects sees pending approvals without asking the live agent.
6. **Agent processes that outlive the daemon.** Orca's relay holds agent
   children in a separate small daemon, spools their stdout with sequence
   numbers, and lets the runtime acknowledge a line only after its journal
   write is durable. Its E2E test restarts the app while an agent is mid-tool
   and mid-approval, and the same PID continues
   ([orca.md §5](orca.md#5-session-state-and-persistence)). herdr hands PTY
   file descriptors to a replacement server ([herdr.md §5](herdr.md#5-session-state-and-persistence)).
   Either is a path to upgrading `oxd` without killing turns.
7. **Safe Unix socket takeover.** Orca binds a private name, claims the socket
   path with an exclusive `link`, proves the incumbent dead by connecting,
   then claims the path with `rename`, and never unlinks it on shutdown. It
   adopted this after 23 defects from one interleaving
   ([orca.md §10](orca.md#10-notable-ideas-and-weaknesses)).
8. **Replay tests of recorded harness wire traffic.** T3 Code records real
   Claude and Codex sessions to NDJSON and replays them through the real
   adapter and orchestrator, with a conformance suite every adapter must pass
   ([t3code.md §9](t3code.md#9-testing)). AionCore replays recorded Claude
   NDJSON through a fake duplex
   ([aionui.md §9](aionui.md#9-testing)). Waits must be event-driven: T3 Code
   bans sleeps and polling in tests by lint.
9. **Durable identity injected into the environment.** cmux and herdr put a
   surface or pane ID and the socket path in each agent's environment, so a
   hook or a hand-started agent binds to the right session without heuristics,
   and both reject stale reports by sequence number
   ([cmux.md §8](cmux.md#8-workspaces-and-worktrees),
   [herdr.md §3](herdr.md#3-driving-agents)).
10. **Worktree operations serialized by a lease.** T3 Code holds a per-path
    lease across turn start, setup, cleanup, and removal, and recreates a
    missing worktree ([t3code.md §8](t3code.md#8-workspaces-and-worktrees)).
    Orca creates locked detached worktrees and runs setup hooks only after a
    trust check ([orca.md §8](orca.md#8-workspaces-and-worktrees)).
11. **Pairing for the iOS client.** cmux encodes a secret-free attach ticket in
    a QR URL and treats an authenticated endpoint key as peer identity
    ([cmux.md §6](cmux.md#6-client-protocol)). Orca issues per-device tokens
    ([orca.md §6](orca.md#6-client-protocol)). Both fit a TLS socket with a
    pinned key.

## Ideas to avoid

1. **Driving agents by screen scraping and keystroke injection.** herdr's 22
   regex manifests, its 300 ms text-then-Enter delay, and its 6,700-line state
   arbitration engine exist because terminal signals are noisy
   ([herdr.md §10](herdr.md#10-notable-ideas-and-weaknesses)). cmux answers
   approvals by typing digit keys ([cmux.md §10](cmux.md#10-notable-ideas-and-weaknesses)).
   Keep structured protocols as the only channel to the agent.
2. **Event streams without sequence numbers.** AionCore broadcasts every event
   to all of a user's sockets. The bus and the per-connection queues drop
   frames under lag, with no replay, so clients re-fetch three REST resources
   to recover ([aionui.md §6](aionui.md#6-client-protocol)).
3. **Two agent stacks during a migration.** AionCore runs a legacy ACP manager
   beside a newer session backend, with duplicate event types and recovery
   gaps ([aionui.md §3](aionui.md#3-driving-agents)). cmux parses the same
   transcripts in TypeScript and in Swift
   ([cmux.md §10](cmux.md#10-notable-ideas-and-weaknesses)). The rewrite should
   have one harness seam and one transcript parser.
4. **Too many processes and protocol versions.** Orca has eight processes that
   own state, with relay capabilities frozen per protocol version
   (63 onward). herdr has three wire protocols with their own compatibility
   tests ([orca.md §10](orca.md#10-notable-ideas-and-weaknesses),
   [herdr.md §10](herdr.md#10-notable-ideas-and-weaknesses)). Use one daemon,
   one protocol with one version and additive capability flags, and at most
   one helper process for agent survival.
5. **Size.** T3 Code's orchestrator is one 20,110-line file, behind 164
   migrations and hundreds of RPC methods. Orca is about 5M lines of
   TypeScript ([t3code.md §10](t3code.md#10-notable-ideas-and-weaknesses),
   [orca.md §10](orca.md#10-notable-ideas-and-weaknesses)). Borrow their
   concepts, not their breadth.
6. **Permissive defaults.** T3 Code defaults new threads to Full access. The
   cmux sidecar auto-approves unless told otherwise. AionCore's `--local` mode
   turns off auth, CSRF, and CORS on loopback
   ([t3code.md §10](t3code.md#10-notable-ideas-and-weaknesses),
   [cmux.md §7](cmux.md#7-approvals-and-permissions),
   [aionui.md §10](aionui.md#10-notable-ideas-and-weaknesses)).
7. **Global edits to every agent's configuration.** cmux rewrites hook
   configuration for about 20 agents in JSON, TOML, YAML, and TypeScript
   formats ([cmux.md §10](cmux.md#10-notable-ideas-and-weaknesses)). Pass
   configuration per launch (flags, `--settings`, environment) wherever the
   harness accepts it.
8. **Two sources of truth for a transcript.** T3 Code keeps its own event log
   and also imports native provider sessions for forks and rollback, which
   needs reconciliation code
   ([t3code.md §10](t3code.md#10-notable-ideas-and-weaknesses)). Decide once
   which transcript facts `oxd` owns and which it reads from the harness.
