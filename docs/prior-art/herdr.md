# herdr: prior art for a Rust Ox rewrite

Read at commit `fc0f99a5c54e40e60270c4f91c20ebaef03bb924` (2026-12-05, shallow clone of 200 commits), version 0.9.5 (`Cargo.toml`). Paths are relative to the repository root.

## 1. Overview

herdr is a tmux-like terminal workspace manager whose niche is owning real panes in which coding agents run, keeping them alive in a background server, and detecting their state (`README.md`, `docs/next/website/src/content/docs/concepts.mdx`). It does not wrap or speak an agent protocol; it owns PTYs and either infers state or receives reports out of band (`README.md`, `docs/next/website/src/content/docs/agents.mdx`).

Stack: one Rust 2021 binary using tokio (multi-thread runtime, channels, timers, `spawn_blocking`), ratatui/crossterm, patched `portable-pty`, vendored C `libghostty-vt` via the local `ghostty-vt` crate, `interprocess` local sockets/named pipes, bincode+serde for the binary client protocol, serde_json+schemars for the JSON API, and TOML config/manifests (`Cargo.toml`, `vendor/libghostty-vt.vendor.json`, `crates/ghostty-vt/src/lib.rs`, `src/protocol/wire.rs`, `src/api/schema.rs`). Platforms are Linux, macOS, and Windows (`src/platform/mod.rs`).

Size excluding git and `vendor/`: 327,699 lines of Rust in 446 files — 292,841 in `src/`, 12,331 in `crates/ghostty-vt`, 22,518 in `tests/`. It has 22 detection manifests (`src/detect/manifests/`), ~5,200 lines of TS/JS/Python/shell integration assets (`src/integration/assets/`), and 4,828 lines of English `.mdx` docs (`docs/next/website/src/content/docs/`). Largest files: `src/pane/terminal.rs` (7,823 lines), `src/pane.rs` (6,937), `src/terminal/state.rs` (6,736), `src/remote/attach.rs` (6,241), `src/protocol/wire.rs` (3,675), `src/server/headless.rs` (3,472).

Recent history: endpoint-generation stability, OSC 7501, detection fixes, live handoff, and crash-safe persistence (`git log --oneline -40`, `CHANGELOG.md`).

## 2. Processes and components

- **Server daemon** (`herdr server`, auto-spawned detached when `herdr` finds no server) runs `HeadlessServer`, owns `AppState` and all PTYs, and listens on two local sockets (`src/server/autodetect.rs`, `src/server/headless.rs`, `src/server/headless/bootstrap.rs`). It ignores SIGHUP so panes outlive the launching shell (`src/server/headless/bootstrap.rs`, `docs/next/website/src/content/docs/persistence-remote.mdx`).
- **TUI client** (`herdr` or `herdr client`) connects to `herdr-client.sock`, renders chrome locally, sends semantic input, and exits on detach while the server keeps running (`src/client/mod.rs`, `src/client/handshake.rs`).
- **CLI, hooks, plugins, and other agents** are one-shot clients of `herdr.sock`, the NDJSON JSON API (`src/cli.rs`, `src/api/client.rs`, `src/api/server.rs`).
- **Remote bridges** (`herdr remote-client-bridge` / `remote-api-bridge`) run on an SSH host and shove the remote socket through SSH command stdio to a local socket, so a local client or CLI attaches through the same protocol (`src/remote/host.rs`, `src/remote/attach.rs`, `src/remote/saved.rs`).
- **Direct terminal clients** (`agent attach`, `terminal attach`, `terminal session observe|control`) use dedicated modes on the same client socket (`ClientConnectionMode` in `src/server/clients.rs`, `src/client/terminal_sessions.rs`).
- **Pane children** are ordinary shells and whatever they launch, including agents (`src/pane.rs`, `src/pty/actor.rs`).

Modules under `src/`: `server`, `client`, `protocol`, `api`, `app`, `terminal`, `pane`, `pty`, `persist`, `detect`, `remote`, `workspace`, `worktree`, `cli`, `config`, `integration`, `platform` (`main.rs`).

```mermaid
flowchart LR
  subgraph Client host
    TUI[herdr TUI client]
    CLI[herdr CLI, hooks, plugins, agents]
    BR[SshStdioBridge]
  end
  subgraph SSH host
    RB[remote-client-bridge / remote-api-bridge]
  end
  subgraph Server process
    CA[client accept + conn threads]
    AA[API accept + conn threads]
    LOOP[HeadlessServer loop: owns App, AppState, TerminalRuntimes]
    PTY[PTY I/O actors]
    BG[background workers: git, worktree, save, waits]
    EH[EventHub: 512 in-memory events]
  end
  SH[shells and agent processes]
  TUI -- herdr-client.sock, bincode --> CA
  CLI -- herdr.sock, NDJSON --> AA
  TUI --> BR --> RB --> CA
  CLI --> BR --> RB --> AA
  CA -- ServerEvent mpsc --> LOOP
  AA -- ApiRequestMessage mpsc --> LOOP
  LOOP -- framed ServerMessage --> CA
  LOOP <--> PTY
  PTY <--> SH
  BG -- AppEvent mpsc --> LOOP
  LOOP --> EH
  AA --> EH
```

Each named session has a directory holding `herdr.sock` and `herdr-client.sock` (`src/session.rs`, `src/server/socket_paths.rs`). IPC uses `interprocess` — Unix socket files with 0600 mode, Windows named pipes with a security descriptor (`src/ipc.rs`, `src/api/server.rs`). The server builds a multi-thread tokio runtime but `block_on`s one task that owns `App` (state plus runtimes) and processes events serially: API requests, `AppEvent`s, client `ServerEvent`s, `render_notify`, and a timer are combined in one `tokio::select!` (`src/server/headless/bootstrap.rs`, `src/server/headless.rs`). External queues drain in batches of 64 per turn to keep rendering fair (`src/server/headless.rs`, `src/server/headless/tests/event_fairness.rs`). Client and API accept/connections are OS threads (`src/thread_spawn.rs`, `src/server/client_accept.rs`, `src/api/server.rs`). Each PTY has I/O actors with separate data, control, and write channels so blocked writes cannot stall reads or resize (`src/pty/actor.rs`, `src/pty/actor/unix.rs`). Background work (git, worktrees, session save, prompt completion, plugins) posts `AppEvent`s or results back to the loop (`src/events.rs`, `src/app/session.rs`, `src/app/api/agents.rs`, `src/app/api/worktrees.rs`). Per-client writer threads have a reliable control lane and a capacity-one droppable render lane, so slow clients drop stale frames (`src/server/client_transport.rs`).

## 3. Driving agents

herdr does not launch harnesses with stream-JSON, ACP, an SDK, or RPC. Agents are ordinary interactive CLIs in a pane's PTY (`src/pane.rs`, `docs/next/website/src/content/docs/agents.mdx`). `agent.start` resolves the pane's foreground shell and types `executable args...` into that shell, then waits for interactive readiness; there is no direct exec or dedicated harness parent (`src/app/agents.rs`). `pane.run` likewise writes a command plus Enter into the shell (`docs/next/website/src/content/docs/agent-automation.mdx`). Input is terminal bytes encoded for the pane's keyboard/mouse modes; output is PTY bytes parsed by libghostty-vt (`src/pty/actor.rs`, `src/pane/terminal.rs`, `crates/ghostty-vt/src/lib.rs`).

Identity and state come from several sources:

- **Foreground process** maps the pane's foreground executable to one of 24 `Agent` variants (`src/detect/mod.rs`, `src/app/agents.rs`, `src/pane/agent_detection.rs`).
- **Screen manifests** are TOML files of prioritized rules over named regions (`bottom_non_empty_lines(12)`, `prompt_box_body`, `osc_title`, etc.), combining `contains`/`regex`/`line_regex` with `all`/`any`/`not` gates and flags `visible_idle`, `visible_working`, `visible_blocker`, `skip_state_update` (`src/detect/manifest.rs`, `src/detect/manifests/claude.toml`). Manifests are locally overridable, hot-reloadable, and remotely updated (`src/detect/manifest_update.rs`, `AGENTS.md`).
- **OSC 7501 program status**: programs may report `idle|working|done|blocked|error`; herdr advertises and parses it (`src/pane/terminal.rs`, `src/pane/osc.rs`, `src/detect/mod.rs`).
- **Hooks and integrations**: panes inherit `HERDR_ENV`, `HERDR_PANE_ID`, `HERDR_BIN_PATH`, `HERDR_SOCKET_PATH`; agents call `pane report-agent`, `report-agent-session`, `release-agent` (`docs/next/website/src/content/docs/add-herdr-support.mdx`, `src/integration/env.rs`, `src/api/schema/panes.rs`). Integrations install native hooks/plugins: Claude's `SessionStart` hook reports session id/path; Kimi's hooks include `PermissionRequest` → blocked; OpenCode/Pi/Hermes get JS/TS/Python plugins (`src/integration/mod.rs`, `src/integration/claude_settings.rs`, `src/integration/assets/claude/herdr-agent-state.sh`, `src/integration/assets/opencode/herdr-agent-state.js`).

Arbitration lives in `TerminalState`: full-lifecycle hooks are authoritative while live, program status and custom hooks hold the pane, screen/process detection is fallback, and process exit clears hook authority; per-source sequence numbers reject stale reports (`src/terminal/state.rs`, `src/app/agents.rs`, `docs/next/website/src/content/docs/add-herdr-support.mdx`). The shared abstraction is data, not a trait: `Agent`/`AgentState` and detection input (`src/detect/mod.rs`) plus `TerminalState` holding detected agent, hook authority, program status, session reference, resume plan, metadata, and presentation (`src/terminal/state.rs`). Resume is also integration-shaped: a reported session id/path or `resume_argv` is validated and typed into the restored shell (`src/agent_resume.rs`, `src/persist/restore.rs`).

## 4. Input during a turn

herdr has no turn object, steering API, or prompt queue. TUI input is classified by the client shell into semantic pane events, sent as `ClientShellPaneInput`, encoded for the pane's keyboard protocol, and written to the PTY actor (`src/client/shell_runtime.rs`, `src/protocol/wire.rs`, `src/server/pane_input.rs`). What the agent does with mid-turn typing is entirely its own TUI behavior.

Automation is PTY injection with agent-aware guards. `pane.send_text`/`send_keys` write text or named chords; `agent.prompt` resolves the live agent, rejects empty text or a `blocked` agent with `agent_blocked`, encodes text plus Enter respecting bracketed paste, injects known agent-specific events (focus-gained for Copilot, paste boundary for Codex on Windows), and enqueues text then Enter with a 300 ms gap through the PTY actor's ordered queue (`src/app/api/agents.rs`, `src/pty/actor.rs`, `docs/next/website/src/content/docs/agent-automation.mdx`). Prompting an already-working agent succeeds (`docs/next/website/src/content/docs/agent-automation.mdx`). `agent.wait` is server-owned and event-driven; `agent.prompt --wait` rejects an already-blocked agent and requires observing `working` or `blocked` within five seconds or returns `agent_prompt_stalled` (`src/api/wait.rs`, `src/api/schema/agents.rs`). It does not track turns: completion of an already-active turn can satisfy the wait (`docs/next/website/src/content/docs/agent-automation.mdx`). Explicit interruption is `agent.send-keys` (`esc`, `enter`, `ctrl+c`) — blind key injection, not semantic interrupt (`src/app/api/agents.rs`).

## 5. Session state and persistence

The server owns live state: the event-loop task owns `App`, hence `AppState` (workspaces, tabs, BSP layouts, focus, terminals) and `TerminalRuntimeRegistry` (PTYs), plus per-client records and the foreground client (`src/app/mod.rs`, `src/app/state.rs`, `src/terminal/runtime_registry.rs`, `src/server/headless.rs`, `src/server/clients.rs`). `TerminalState` owns agent identity, cwd, labels, hook authority, session refs, and sequences; `PaneState` is only view state (`src/terminal/state.rs`, `src/pane/state.rs`). Clients keep UI state, cached endpoint snapshots, focus/view choices, and per-client seen badges; they do not own panes (`src/client/shell.rs`, `src/client/shell/state.rs`).

Persistence is a snapshot, not a transcript or event log. `session.json` (version 3) stores workspaces, tabs, layout, cwd, labels, pane numbers, focus, zoom, worktree membership, agent kind, session reference, resume argv, and launch argv (`src/persist/snapshot.rs`). Optional `session-history.json` stores ANSI screen history when `experimental.pane_history` is enabled, checked against a layout fingerprint (`src/persist/io.rs`, `docs/next/website/src/content/docs/session-state.mdx`). Saves are debounced 5 s, run on a named background thread, checkpointed before pane exit, saved on shutdown, and atomic via temp file + `sync_all` + rename + directory sync (`src/persist/io.rs`, `src/app/session.rs`, `src/app/mod.rs`). The writer retains up to 48 layout snapshots at 15-minute intervals in `session-snapshots/` and three recovery copies in `session-backups/` (`src/persist/writer.rs`). There is no transcript store: scrollback lives in memory in the emulator, and events are only the last 512 in `EventHub` (`src/api/event_hub.rs`).

Restore rebuilds the workspace/tab/pane shape, spawns fresh shells in saved cwds, optionally replays history, and resumes supported agents by typing a reported resume command into the new pane; unsupported or stale refs restore as plain shells, and failed spawns leave an error pane (`src/persist/restore.rs`, `src/agent_resume.rs`, `docs/next/website/src/content/docs/session-state.mdx`). Detach keeps the server and processes running (`src/server/headless.rs`). Client reconnect is independent per endpoint: `EndpointSupervisors` reconnects with backoff and power handling (`src/client/endpoint/supervisor.rs`). On a new connection the client gets a fresh `ClientShellSnapshot` and full `PaneSurfaceFrame` keyed by `boot_id`/revisions, discarding cached baselines (`src/protocol/wire.rs`, `src/client/shell_runtime.rs`, `src/server/headless/surface_interest.rs`). Live handoff (Unix, opt-in `--handoff`) passes PTY fds and session state to a replacement server; in-flight requests, waits, subscriptions, and client sockets are interrupted and retried (`src/server/handoff.rs`, `src/handoff_runtime.rs`, `docs/next/website/src/content/docs/session-state.mdx`).

## 6. Client protocol

Two local protocols plus direct-terminal streams, all over `interprocess` sockets (`src/ipc.rs`, `src/server/socket_paths.rs`).

**Public JSON API (`herdr.sock`).** One JSON object per line: requests are `{"id","method","params"}`, replies `{"id","result"}` or `{"id","error":{"code","message"}}`; methods are dot-named (`src/api/schema/operations.rs`, `src/api/schema/response.rs`, `docs/next/website/src/content/docs/socket-api.mdx`). A macro generates `Method`, recording whether a method changes UI and whether client shells may call it; schemars emits the schema served by `herdr api schema` (`src/api/schema/operations.rs`, `src/cli/api.rs`). `events.subscribe` replies `subscription_started` then streams event lines; subscriptions poll the `EventHub` and pane state, and a reader past the 512-event buffer gets `events_lost` and must resync (`src/api/server.rs`, `src/api/subscriptions.rs`, `src/api/event_hub.rs`). `events.wait`, `agent.wait`, and `pane.wait-output` poll on the connection thread (`src/api/wait.rs`).

**TUI binary protocol (`herdr-client.sock`).** Frames are `[u32 LE length][bincode]`, 2 MB normal / 32 MB graphics cap, `PROTOCOL_VERSION = 22` (`src/protocol/wire.rs`). `ClientMessage` covers terminal hello/input/resize, direct attach/observe/control, clipboard images, graphics replies, and client-shell hello/resize/semantic input/endpoint requests/theme/focus; `ServerMessage` covers welcome, terminal ANSI frames, graphics, notifications, clipboard, titles, snapshots, pane surfaces, patches, mode changes, and endpoint control (`src/protocol/wire.rs`). Encodings are `TerminalAnsi` for direct terminal clients and `SemanticFrame` for shells (`src/server/render_stream.rs`).

The stable endpoint generation 1 negotiates named JSON codecs (`endpoint.hello.v1`, `shell.snapshot.v1`, `shell.surface.v1`, `shell.input.semantic.v1`, `shell.blob.v1`) carried inside `EndpointControl` frames, plus optional capabilities (`surface_reuse`, `surface_delta`, `surface_scroll`, `surface_interest`, `health_check`, agent-view/completions) (`src/protocol/endpoint.rs`, `src/client/handshake.rs`). Codecs and bincode digests are frozen in tests, and new enum values need `Unknown` fallbacks (`src/protocol/wire.rs`, `src/protocol/endpoint.rs`, `AGENTS.md`).

Streaming to a client shell: the server sends `ClientShellSnapshot` — boot id, revision, focused ids, workspaces, tabs, panes, agents, commands, keybinding text, tab-bar status, announcements — and renders only the active tab's pane area as `PaneSurfaceFrame` cells, excluding sidebar/tab bar/overlays (`src/protocol/wire.rs`, `src/server/client_shell.rs`). Later changes are `PaneSurfacePatch` rows of changed cell spans against `base_surface_revision`, plus updated pane metadata and cursor (`src/protocol/wire.rs`, `src/protocol/surface_delta.rs`). The client renders sidebar, tabs, overlays, and input locally and sends semantic keys/mouse tagged with a pane id (`src/client/shell/render.rs`, `src/client/shell/state.rs`). A `surface_interest` lease ensures only the selected shell receives pane screens while other endpoints get snapshots, agent state, and notifications (`src/server/headless/surface_interest.rs`, `docs/next/website/src/content/docs/connecting-machines.mdx`). Direct observe/control prints NDJSON `terminal.frame`/`terminal.closed` lines with base64 ANSI; one controller owns input/resize, observers are read-only (`src/client/terminal_sessions.rs`, `docs/next/website/src/content/docs/socket-api.mdx`).

## 7. Approvals and permissions

herdr has no approval protocol and never answers an agent dialog. Agents draw approvals in the terminal; herdr marks the pane `blocked` via manifest rules matching approval prompts (Claude's "Do you want to proceed?" and numbered Yes/No options) or hooks reporting blocked states such as `PermissionRequest` (`src/detect/manifests/claude.toml`, `src/detect/mod.rs`, `src/integration/mod.rs`). State rolls up to tabs, workspaces, the sidebar, and notifications; clients present badges/toasts/system notifications per local policy (`src/workspace/aggregate.rs`, `src/server/notifications.rs`, `src/client/shell/notification_policy.rs`, `docs/next/website/src/content/docs/agents.mdx`). The user focuses/attaches the pane and sends keys through the PTY or `agent send-keys`; `agent.prompt` and `--wait` refuse a blocked agent with `agent_blocked` so scripts do not type into a dialog (`src/app/api/agents.rs`, `docs/next/website/src/content/docs/agent-automation.mdx`). The decision and dialog remain with the agent; herdr only classifies and surfaces it (`docs/next/website/src/content/docs/agents.mdx`).

## 8. Workspaces and worktrees

A workspace is the top-level container owning tabs and panes, with a stable id and identity cwd; a tab is a BSP layout; a pane is view state attached to a server `TerminalId` (`src/workspace.rs`, `src/workspace/tab.rs`, `src/layout.rs`, `src/pane/state.rs`). Parallel work is isolated only at checkout level: a worktree is an ordinary workspace carrying `WorktreeSpaceMembership` (`key`, `label`, `repo_root`, `checkout_path`, `is_linked_worktree`), grouped with its parent repo workspace (`src/workspace.rs`, `src/app/api/worktrees.rs`).

`worktree.create` runs `git worktree add` for an existing branch or a new branch from a base ref, under `<worktrees.dir>/<repo>/<branch-slug>` unless a path is given, then opens a workspace there; `open` attaches an existing checkout, `list` discovers checkouts, and `remove` runs `git worktree remove` (never deleting branches), refusing dirty checkouts without force and shutting down workspace runtimes first (`src/worktree.rs`, `src/app/api/worktrees.rs`, `src/app/worktrees.rs`). Git runs non-interactively off the main loop; reads are bounded by a semaphore and creates/removes are tracked as pending operations with results as `AppEvent`s (`src/app/mod.rs`, `src/events.rs`, `src/app/api/worktrees.rs`). Saved memberships are revalidated without blocking restore; operations on a still-validating membership return `worktree_operation_in_progress` (`src/persist/restore.rs`, `tests/session_restore.rs`).

There is no filesystem, credential, or process isolation: all panes run as the same user under one server, and each worktree workspace is just a checkout plus its own panes (`src/pty/backend.rs`, `src/workspace.rs`).

## 9. Testing

The suite is `cargo nextest` plus Python/Bun maintenance and contract tests (`justfile`). There are 4,081 `#[test]` occurrences; `tests/` alone is 22,518 lines in 31 files, and large in-crate suites such as `src/server/headless/tests/mod.rs` (8,430 lines) test the loop directly (`src/server/headless/tests/`).

Integration tests spawn real `herdr server` and `herdr client` binaries via `CARGO_BIN_EXE_herdr` in isolated `XDG_CONFIG_HOME`/`XDG_RUNTIME_DIR` with `SHELL=/bin/sh`, registering PIDs/runtime dirs for cleanup and waiting on sockets (`tests/support/mod.rs`, `tests/cli/harness.rs`). API tests speak NDJSON directly; client tests hand-encode/decode bincode varints to check frames, handshakes, snapshots, surfaces, patches, and multi-client behavior (`tests/support/mod.rs`, `tests/multi_client.rs`, `tests/client_mode.rs`). Dedicated files cover detach/reattach, shutdown, handoff, restore, remote attach, and machines (`tests/detach_reattach.rs`, `tests/host_shutdown.rs`, `tests/live_handoff.rs`, `tests/session_restore.rs`, `tests/remote_attach.rs`, `tests/machine_api.rs`).

Agent interaction is tested without models: fake `pi`/agent shell scripts log argv, report state through the real `herdr pane report-agent` CLI, and read prompts from stdin while tests drive `agent start`/`prompt`/`wait` over the API (`tests/cli/agents.rs`). CLI logic uses a fake JSON socket server (`tests/cli/agent_transport.rs`, `tests/cli/agent_wait.rs`). Hook scripts are fed payloads with `HERDR_PANE_ID`/`HERDR_SOCKET_PATH` and their emitted JSON is asserted (`tests/cli/hooks.rs`, `src/integration/tests.rs`); detection is tested with synthetic manifests for regions, gates, priority, skip semantics, caching, and reload, while AGENTS.md forbids freezing captured agent screens and requires live smoke tests for manifest changes (`src/detect/manifest/tests.rs`, `AGENTS.md`). Integration assets have Bun tests (`src/integration/assets/herdr-agent-state.test.ts`). Maintenance tests cover hot-path and packaging contracts; manual benchmarks and dbus/launchd/SSH tests are `#[ignore]`d (`justfile`, `src/server/headless/tests/event_fairness.rs`).

## 10. Notable ideas and weaknesses

**Worth borrowing**

- One owner loop for all state with pure `AppState`/actions separate from PTYs and rendering; background threads report by channel; PTY actors split reads/writes/control; per-client reliable control lane plus droppable render lane (`AGENTS.md`, `src/app/state.rs`, `src/app/actions.rs`, `src/events.rs`, `src/server/headless.rs`, `src/pty/actor.rs`, `src/server/client_transport.rs`).
- A broad schema-generated JSON API for scripts/agents separate from a compact binary UI protocol lets CLI, hooks, plugins, agents, and tests share one control surface while the UI gets cell patches (`src/api/schema/operations.rs`, `src/protocol/wire.rs`, `docs/next/website/src/content/docs/socket-api.mdx`).
- Endpoint generations with named negotiated codecs/capabilities, frozen wire digests, `Unknown` enum fallbacks, and `endpoint_generation` in status/update metadata make client updates independent of server replacement (`src/protocol/endpoint.rs`, `src/client/handshake.rs`, `tests/support/mod.rs`, `AGENTS.md`). `surface_interest` leases and per-endpoint reconnect supervisors scale to many machines (`src/server/headless/surface_interest.rs`, `src/client/endpoint/supervisor.rs`).
- Server renders pane grids and sends metadata snapshots plus cell patches; client renders chrome, owns keybindings/theme, and returns semantic input — directly applicable to native Mac/iOS clients (`src/protocol/wire.rs`, `src/client/shell/render.rs`).
- Agent integration via env vars and a tiny reporting CLI/socket, sequence-numbered reports that reject stale updates, hooks for durable session/resume info, and data-driven hot-reloadable detection manifests as fallback (`docs/next/website/src/content/docs/add-herdr-support.mdx`, `src/terminal/state.rs`, `src/detect/manifest.rs`).
- Atomic debounced snapshots with exit checkpoints, bounded recovery snapshots/backups, stale-membership validation, error panes on failed restore, and Unix fd handoff (`src/persist/io.rs`, `src/persist/writer.rs`, `src/persist/restore.rs`, `src/server/handoff.rs`).

**Avoid**

- **Size and in-progress layering:** ~293k lines in `src/` with 4–8k-line core modules and a very wide `App` struct (`src/app/mod.rs`, `src/pane/terminal.rs`, `src/terminal/state.rs`). Comments describe an ongoing migration from pane-owned runtime to a terminal layer, and AGENTS.md warns contributors not to deepen server/TUI coupling (`src/terminal/runtime.rs`, `AGENTS.md`). Start with target boundaries.
- **Protocol sprawl:** private bincode protocol with its own version, frozen generation-1 JSON-in-bincode endpoint protocol with codecs/capabilities, a separate NDJSON API with subscription framing, and direct attach/observe/control modes, each with its own compatibility and shape tests (`src/protocol/wire.rs`, `src/protocol/endpoint.rs`, `src/api/server.rs`, `src/client/terminal_sessions.rs`). One versioned schema plus capability negotiation would carry less machinery.
- **Screen scraping as primary integration:** 22 manifests of regexes over rendered screens, priority ladders, regions, `not` gates, and `skip_state_update` heuristics are coupled to each CLI's UI and need constant fixes (`src/detect/manifests/claude.toml`, `src/detect/mod.rs`, `CHANGELOG.md`). Fine as fallback; structured protocols (ACP/JSON-RPC/stream-JSON) avoid the maintenance and races.
- **Input timing heuristics:** `agent.prompt` depends on a 300 ms text/Enter delay, bracketed-paste encoding, injected focus events, Windows-only paste boundaries, a five-second stalled heuristic, and per-agent special cases in one handler (`src/app/api/agents.rs`, `src/api/wait.rs`). Fragile; evidence for owning a real submission channel when the harness offers one.
- **Duplicated presentation and seen state:** each client tracks completion badges separately from server seen state using `completion_seq` heuristics, with documented disagreement with the API (`docs/next/website/src/content/docs/agent-automation.mdx`, `src/server/client_shell.rs`). The snapshot also carries presentation-ish data (tab-bar segments, keybindings, release notes, commands), so the split is not clean (`src/protocol/wire.rs`).
- **Heavy native dependency:** vendored C `libghostty-vt` with a Zig build and tracked local patches plus patched `portable-pty` is a real maintenance and cross-compilation cost (`Cargo.toml`, `vendor/libghostty-vt.patches.md`, `vendor/portable-pty.patches.md`, `AGENTS.md`). Decide deliberately whether to pay it or isolate the emulator.
- **Mixed runtime style:** tokio is mostly channels/timers/`spawn_blocking` while sockets are blocking and polled — client accepts checked every 250 ms, API connections sleeping 100 ms, writers on OS threads with condition variables (`src/server/headless.rs`, `src/api/server.rs`, `src/server/client_transport.rs`). Choose async I/O or thread-and-channel, not both.
- **Persistence limits:** snapshots restore layout, not processes; pane history is opt-in (secrets); the event hub keeps only 512 in-memory events so subscribers resync on `events_lost`; live handoff is experimental and drops in-flight requests (`docs/next/website/src/content/docs/session-state.mdx`, `src/api/event_hub.rs`, `src/server/handoff.rs`). A durable resumable event/session cursor is worth designing in from the start.
- **Heuristic state arbitration:** `TerminalState` is a 6,700-line arbitration engine over hooks, program status, screen signals, process exit, pending-idle confirmations, sequences, and suppressions (`src/terminal/state.rs`, `src/pane/agent_detection.rs`). Most of that exists because sources are noisy; structured harness state would remove it.
