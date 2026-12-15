# AionUi and AionCore

Read on 2026-12-14 at `iOfficeAI/AionUi` `main` commit
`e108b6b56b1a6eb99a00904878d0582f657b2908` (2026-11-05, v2.2.2;
`package.json`) and its sibling `iOfficeAI/AionCore` commit
`503a87199eb978790ca77675b39c84b241535bf3` (2026-10-15, v0.2.2;
`AionCore/Cargo.toml`). Paths below are relative to the clone root; AionCore
is the nested clone `AionCore/`. The split matters: AionUi is now mostly the
Electron/React shell, while conversations, agents, persistence, and scheduling
live in the Rust AionCore server (`docs/architecture/overview.md`).

## 1. Overview

AionUi is a cross-platform "cowork" desktop app that puts a built-in agent and
roughly thirty external CLI agents behind one chat UI, with a browser WebUI,
an Expo/React Native mobile app, messaging-channel bots, and cron-scheduled
runs (`readme.md`; `packages/desktop`, `packages/web-host`, `packages/web-cli`,
`mobile/`). The desktop shell is Electron + React + Arco Design, built with
Bun and Electron Vite (`AGENTS.md`, `package.json`,
`packages/desktop/electron.vite.config.ts`).
The real backend is AionCore, a Rust workspace of 27 crates using Axum 0.8,
Tokio, SQLite via sqlx, JWT/CSRF auth, and a WebSocket event bus
(`AionCore/ARCHITECTURE.md`, `AionCore/Cargo.toml`). AionCore also embeds the
built-in agent engine from the separate `aionrs` repository as git
dependencies (`AionCore/Cargo.toml`: `aion-agent`, `aion-providers`,
`aion-types`, `aion-protocol`, `aion-config`, `aion-mcp`).

Size at these commits, counted with `cloc` excluding dependencies, build
output, and `.git`: AionUi has 222,081 lines of TypeScript in 1,612 files,
plus 28,954 Markdown, 5,552 CSS, 4,873 JavaScript, and 321,197 code lines in
total across all languages (including tests and mobile; `package.json`,
`mobile/package.json`). AionCore has 351,566 lines of Rust in 942 files,
3,344 SQL, and 397,320 code lines total (`AionCore/Cargo.toml`,
`AionCore/crates`). Recent commits are maintenance: AionUi's last 20 are docs, CI, and UI
fixes; AionCore's are CLI version and ACP registry pin bumps (`git log`).

## 2. Processes and components

```mermaid
flowchart LR
  subgraph Clients
    R["Electron renderer<br/>(React)"]
    W["Browser WebUI"]
    M["Expo mobile app"]
    B["Channel bots / cron"]
  end
  subgraph Electron["Electron main process"]
    EM["window/OS IPC,<br/>tray, updater"]
    EH["web-host static server<br/>+ /api and /ws proxy"]
  end
  subgraph Core["aioncore (Rust, Axum + SQLite)"]
    HTTP["REST /api/*"]
    WS["WebSocket /ws<br/>BroadcastEventBus"]
    CS["ConversationService<br/>WorkerTaskManager"]
  end
  S1["claude CLI<br/>(stream-json, persistent)"]
  S2["codex app-server --stdio<br/>(JSON-RPC, persistent)"]
  S3["agy CLI<br/>(one process per turn)"]
  S4["ACP adapter process<br/>(JSON-RPC over stdio)"]
  S5["in-process aionrs engine"]
  MCP["MCP servers /<br/>antigravity-hook child"]
  R -->|"HTTP + WS directly<br/>127.0.0.1:port"| HTTP
  R -->|"native OS only"| EM
  W --> EH --> HTTP
  M -->|"HTTP + WS"| HTTP
  B --> CS
  HTTP --> CS
  WS --> CS
  CS --> S1 & S2 & S3 & S4 & S5
  S1 & S2 & S3 & S4 --> MCP
```

Electron's main process resolves the bundled `aioncore` binary
(`packages/desktop/src/process/backend/binaryResolver.ts`), launches it as a
child with `--port`, `--data-dir`, `--parent-pid`, `--log-level`,
`--app-version`, and `--local` for the desktop case
(`packages/web-host/src/backend-launcher.ts`), waits for the
`AIONCORE_LISTENING`/`AIONCORE_READY` stdout markers and `/health`
(`packages/web-host/src/backend-launcher.ts`), and owns lifecycle and a
crash-restart window (`packages/desktop/src/index.ts`,
`packages/web-host/src/backend-launcher.ts`). AionCore exits when the
`--parent-pid` parent dies (`AionCore/crates/aionui-app/src/main.rs`,
`.../bootstrap`), and holds a data-directory instance lock so only one daemon
owns the SQLite file (`AionCore/crates/aionui-app/src/main.rs`,
`.../bootstrap/instance_guard.rs`). In WebUI mode the same Electron main
process starts `@aionui/web-host`, whose static server serves the renderer and
reverse-proxies `/api/*` and `/ws` to the already-running backend
(`packages/desktop/src/index.ts`, `packages/web-host/src/index.ts`,
`packages/web-host/src/static-server.ts`). Mobile talks to an AionCore instance over LAN via REST and WebSocket with a
JWT (`mobile/src/services/api.ts`, `mobile/src/services/websocket.ts`).

AionCore's layout is layered: foundation crates (`aionui-common`,
`aionui-api-types`, `aionui-db`, `aionui-assets`, `aionui-runtime`,
`aionui-process`), capability crates (`aionui-auth`, `aionui-realtime`),
domain crates (conversation, session, ai-agent, project, file, team, channel,
cron, mcp, extension, and others), and the composition crate `aionui-app`
(`AionCore/ARCHITECTURE.md`, `AionCore/Cargo.toml`). Domain
crates follow `lib.rs`/`routes.rs`/`service.rs`/`state.rs`, with all service
assembly in `AppServices` and per-domain `RouterState`s
(`AionCore/ARCHITECTURE.md`). HTTP types live in `aionui-api-types` with no
Axum dependency, and SQLite access goes through `I*Repository` traits
(`AionCore/ARCHITECTURE.md`, `AionCore/crates/aionui-db`).

## 3. Driving agents

AionCore routes a conversation by its catalog `backend` label, not by a single
transport (`AionCore/crates/aionui-ai-agent/src/factory/acp.rs`,
`route_for_backend`): `claude` and `codex` go to a direct-CLI
`SessionAgentTask`; `antigravity` goes to its own direct-CLI factory; every
other ACP vendor goes to the `AcpAgentManager`; `aionrs` (sold as "Aion CLI")
is the in-process built-in engine (`AionCore/crates/aionui-db/migrations/001_initial_schema.sql`,
`AionCore/crates/aionui-ai-agent/src/factory/aionrs.rs`).

- **Claude Code, direct stream-JSON.** One persistent `claude` process per
  session, launched with `--session-id` (fresh), `--resume <id>` (resume), or
  `--resume <parent> --fork-session`, plus `--permission-mode`, `--mcp-config`,
  `--append-system-prompt`, and other init flags. Prompts are written to the
  retained stdin and stdout NDJSON frames are parsed into canonical session
  events (`AionCore/crates/aionui-session/src/backend/claude_conn.rs`,
  `.../adapter/claude.rs`). Idle sessions may be suspended and woken by
  re-spawning `--resume` (`.../claude_conn.rs`, `.../backend/suspend.rs`).
- **Codex, `codex app-server --stdio`.** Persistent JSON-RPC process per
  session (`thread/start`, `turn/start`, `turn/steer`, request-approval
  methods, `thread/fork`, etc.), with the same idle suspend/wake re-spawn and
  `thread/resume` (`AionCore/crates/aionui-session/src/backend/codex_conn.rs`).
- **Antigravity (`agy`), one process per turn.** `agy -p <prompt>
  --output-format stream-json --dangerously-skip-permissions --print-timeout 1h`
  with `--add-dir <workspace>`, `--conversation <id>` for continuation or
  `--new-project`; output is stream-JSON. Its argv is built per turn because
  the CLI has no persistent stdin mode (`AionCore/crates/aionui-session/src/backend/antigravity/argv.rs`,
  `.../antigravity/mod.rs`, `.../migration 034`).
- **ACP vendors.** One agent process per session, spoken to with JSON-RPC 2.0
  over a child's stdio using the official Rust `agent-client-protocol` SDK:
  `initialize`, `session/new`, `session/prompt`, `session/load`/`resume`,
  `session/set_mode`, `session/set_config_option`, permission requests,
  `terminal/*`, and client-side `fs` capabilities (not declared)
  (`AionCore/crates/aionui-ai-agent/src/protocol/acp.rs`). Launch commands and
  args come from the `agent_metadata` SQLite table, seeded by migrations:
  native CLIs with ACP flags such as `gemini --acp` and `cursor-agent acp`,
  or `bun`/`npx` bridge packages such as `pi-acp`
  (`AionCore/crates/aionui-db/migrations/001_initial_schema.sql`,
  `.../023_add_pi_builtin_acp_agent.sql`,
  `.../025_sync_and_add_acp_registry_agents.sql`). A managed Node runtime and
  PATH enhancement supply node/bun/npx without ambient PATH dependence
  (`AionCore/ARCHITECTURE.md`, `AionCore/crates/aionui-runtime`).
- **Built-in aionrs.** Runs inside the AionCore process via the `aion-agent`
  library (`AgentEngine`, `AgentBootstrap`, MCP manager), calling configured
  model-provider APIs directly and emitting events through an `OutputSink`
  (`AionCore/crates/aionui-ai-agent/src/factory/aionrs.rs`,
  `.../manager/aionrs/agent.rs`).

The abstraction is currently doubled. Production conversation code holds an
`AgentInstance` closed enum with `Acp`, `Aionrs`, `Session`, and a test-only
`Mock` variant; its small `IAgentTask` trait covers common lifecycle,
subscribe, send, cancel, and kill operations, while type-specific operations
are inherent methods reached by matching the enum
(`AionCore/crates/aionui-ai-agent/src/agent_task.rs`). Under that,
`aionui-session` defines a newer "clean-slate" seam: `SessionBackend` and
`BackendConnection` traits where only `Command` goes down and
`SessionEnvelope`s go up, plus a pure reducer folding `SessionEvent` into a
four-variant `SessionState` FSM; each backend (Claude, Codex, ACP,
Antigravity) implements the trait and cannot touch the FSM
(`AionCore/crates/aionui-session/src/lib.rs`,
`.../backend/mod.rs`, `.../state.rs`, `.../reducer.rs`). Comments state the
older ACP manager still serves OpenCode/Gemini/Hermes while Claude and Codex
use the new session backend (`AionCore/crates/aionui-session/src/backend/mod.rs`,
`.../factory/acp.rs`). Both paths normalize vendor output into a canonical
event stream (`AgentStreamEvent` for the legacy path, `SessionEvent` for the
new one) with capabilities that gate commands, prompt blocks, modes, model
switching, and mid-turn delivery (`AionCore/crates/aionui-session/src/capability.rs`,
`.../backend/descriptor.rs`).

## 4. Input during a turn

A conversation allows exactly one active turn. `send_message` validates
ownership and non-empty content, resolves attachments and mentions, then
tries to claim the conversation in `ConversationRuntimeStateService`; a
second claim while a turn is active returns 409 `Busy`
(`AionCore/crates/aionui-conversation/src/service.rs`,
`.../runtime_state.rs`). There is one exception: if a turn is active and the
agent reports `supports_midturn_delivery()`, the message rides the current
turn. That flag is true only for the clean-slate Claude and Codex session
backends; it is deliberately separate from `accepts_proactive_input` and from
the ACP `steer` command capability, which the code says the conversation
layer does not route today (`.../aionui-session/src/capability.rs`,
`.../aionui-ai-agent/src/agent_task.rs`). Mid-turn delivery persists the user
message with a pending receipt status, broadcasts `message.userCreated` with a
`client_msg_id`, calls `deliver_midturn` (Claude stdin frame; Codex
`turn/steer` with `clientUserMessageId`), and later flips the row with
`message.statusChanged` when the backend echoes consumption; if a permission
or question card is pending, steering is refused so the request falls through
to the busy path; if Codex reports the turn just ended, the already-persisted
message opens a new turn (`AionCore/crates/aionui-conversation/src/service.rs`,
`deliver_midturn_message`, `steer_rejection_is_turn_ended`). For every other
backend — all ACP agents, Antigravity, aionrs — a message during a turn has no
queue and no steering; the client must cancel first. `POST
/api/conversations/{id}/cancel` checks the turn id, marks cancelling, calls
`agent.cancel()`, notifies the UI, and for ACP/Antigravity arms a 15-second
watchdog that kills the task if the cancel does not drain; a cancel arriving
while the agent is still being built is deferred and applied before the prompt
is sent (`AionCore/crates/aionui-conversation/src/service.rs`,
`cancel_with_cause`, `.../turn_orchestrator.rs`). The only message queue is
`aionui-session-message`, for one agent conversation messaging another across
sessions: in-memory, 20 per target, 10 minute TTL, one delivery per target per
tick into the same `send_message` path
(`AionCore/crates/aionui-session-message/src/queue.rs`, `.../lib.rs`). A
`command_queue_enabled` setting exists only in API types
(`AionCore/crates/aionui-api-types/src/system.rs`).

## 5. Session state and persistence

AionCore owns session state. Live agent processes are held by the worker task
manager keyed by conversation id, and transient turn ownership, cancellation,
deferred cancels, and deferred restart flags live in an in-memory
`ConversationRuntimeStateService` guarded by a mutex
(`AionCore/crates/aionui-conversation/src/runtime_state.rs`,
`AionCore/crates/aionui-ai-agent/src/agent_task.rs`). Durable state is
SQLite: `conversations` rows hold type, status, model, and a JSON `extra`
column (workspace, agent/model/mode/skill/MCP snapshots); `messages` holds the
entire visible transcript as typed rows (`text`, `tool_call`, `tool_group`,
`tips`, `permission`, `ask`, etc.) with JSON `content`, position, status
(`work`, `finish`, `error`, `pending`), hidden flag, timestamp, and
`backend_turn_id`; `acp_session` stores the backend session id/resume anchor,
status, and config snapshot per conversation (`AionCore/crates/aionui-db/migrations/001_initial_schema.sql`,
`.../036_conversation_fork.sql`). There is no event-sourced transcript: the
stream relay writes message rows as it goes, inserting a text/thinking
segment row on the first chunk and flushing it every 20 chunks, then
finalizing the text at turn end; tool rows are written on tool events
(`AionCore/crates/aionui-conversation/src/stream_relay.rs`,
`.../stream_persistence.rs`). AionCore does not replay missed WebSocket events
after reconnect. On startup it runs a recovery pass over rows left in
`work`, finishing visible text, hiding empty placeholders, and rewriting
in-progress tool rows to cancelled because the old CLI processes died with
the old daemon (`AionCore/crates/aionui-conversation/src/startup_recovery.rs`,
wired in `AionCore/crates/aionui-app/src/router/state.rs`). A client restores a
conversation by fetching the conversation (which includes a runtime summary
with `is_processing` and `pending_confirmations`), its paged messages, and
the pending confirmations list, then subscribing to WebSocket events
(`AionCore/crates/aionui-api-types/src/conversation.rs`,
`packages/desktop/src/renderer/pages/conversation/runtime/useConversationRuntimeView.ts`,
`packages/desktop/src/renderer/pages/conversation/Messages/usePendingConfirmationsRecovery.ts`).
The session reducer rehydrates any crash to `Idle`, keeping only the resume
anchor, not mid-turn phase (`AionCore/crates/aionui-session/src/backend/rehydrate.rs`).

## 6. Client protocol

The transport is plain HTTP on localhost (or through the web-host proxy) for
requests, plus one WebSocket at `/ws` for server-pushed events. REST responses
use `{success, data, message}` or `{success:false, error, code, details}`, with
camelCase JSON and routes such as `/api/conversations/{id}/messages`,
`/confirmations/{callId}/confirm`, `/asks/{requestId}/answer`, `/cancel`,
`/runtime/ensure`, `/runtime/restart` (`AionCore/ARCHITECTURE.md`,
`AionCore/crates/aionui-api-types/src/conversation.rs`,
`AionCore/crates/aionui-conversation/src/routes.rs`). WebSocket frames are
`{ "name": "domain.action", "data": {...} }` (`AionCore/ARCHITECTURE.md`,
`AionCore/crates/aionui-api-types/src/websocket.rs`). The renderer keeps its
old Electron-IPC-shaped bridge API, mapped onto HTTP and WebSocket in one
adapter; only native operations (windows, dialogs, tray, updater, theme, deep
links) remain Electron IPC (`packages/desktop/src/common/adapter/ipcBridge.ts`,
`.../httpBridge.ts`, `docs/architecture/overview.md`). In the browser WebUI, calls go same-origin
and the web-host static server proxies them (`packages/desktop/src/common/adapter/httpBridge.ts`,
`packages/web-host/src/static-server.ts`). Mobile builds REST calls with
axios and its own WebSocket manager, passing the JWT as a WebSocket
subprotocol and answering server pings (`mobile/src/services/api.ts`,
`mobile/src/services/websocket.ts`).

Streaming deltas arrive as `message.stream` frames whose payload carries
`conversation_id`, `msg_id`, `turn_id`, `user_id`, `type`, `data`, `hidden`,
and optionally `backend_turn_id`; `type` is the serialized agent-event tag
(`text`, `thinking`, `tool_call`, `tool_group`, `permission`, `ask`, `tips`,
`error`, `finish`, etc.) and `data` holds the event body, with all keys forced
to snake_case (`AionCore/crates/aionui-conversation/src/stream_relay.rs`,
`forward_to_websocket_with_msg_id`, `broadcast_stream_payload`). Text and
thinking chunks accumulate into one UI message keyed by `msg_id`; the relay
persists those segments in parallel and may send a final text override at
turn end (`AionCore/crates/aionui-conversation/src/stream_relay.rs`,
`.../stream_persistence.rs`). Turn lifecycle is additionally signaled by
`turn.completed`, `message.userCreated`, `message.statusChanged`,
`confirmation.remove`, `conversation.listChanged`, `conversation.nameUpdated`,
`conversation.artifact`, `runtime.statusChanged`, and numerous `team.*` and
project/SCM events (`AionCore/crates/aionui-conversation/src/service.rs`,
`.../stream_relay.rs`, `.../background_stream.rs`,
`AionCore/crates/aionui-conversation/src/routes.rs`). The backend publishes every event on one process-wide `broadcast` bus; a
bridge task forwards each event to all WebSocket connections of the payload's
`user_id` (or all connections for a small global-event whitelist). There is no
per-conversation subscription, sequence number, or replay, and a lagged bus
or full per-connection queue drops events
(`AionCore/crates/aionui-realtime/src/broadcaster.rs`, `.../manager.rs`,
`AionCore/crates/aionui-app/src/router/routes.rs`). Clients therefore buffer
outbound frames, reconnect with exponential backoff, synthesize a local
`realtime.reconnected` event, and re-fetch REST state when they need to
resynchronize (`packages/desktop/src/common/adapter/browser.ts`,
`.../httpBridge.ts`,
`packages/desktop/src/renderer/components/layout/Sider/useSiderTeamRunning.ts`).

## 7. Approvals and permissions

Permissions are transient, not persisted transcript rows. For ACP agents the
protocol layer routes `session/request_permission` into a `PermissionRouter`
that keeps a map of tool-call id to a oneshot responder plus the recoverable
`Confirmation` card, auto-approves only AionUi's own team MCP tools, emits an
`AcpPermission` stream event (which becomes a `message.stream` permission or
ask frame), and waits until `confirm` sends the chosen ACP option id back on
the oneshot (`AionCore/crates/aionui-ai-agent/src/manager/acp/permission_router.rs`,
`.../protocol/acp.rs`). The user answers with `POST
/api/conversations/{id}/confirmations/{callId}/confirm` (body carries
`msg_id` and the chosen confirm key/option) or, for structured questions, the
separate `POST .../asks/{requestId}/answer` with `answers[]` or `decline:true`;
the service finds the pending confirmation, calls the agent's confirm/answer
handler, and broadcasts `confirmation.remove` so every client drops the card
(`AionCore/crates/aionui-conversation/src/routes.rs`, `.../service.rs`,
`AionCore/crates/aionui-api-types/src/confirmation.rs`). Because cards are
not stored, a reloaded or reconnected client rebuilds them from `GET
/api/conversations/{id}/confirmations`, which asks the live agent for its
pending requests (`packages/desktop/src/renderer/pages/conversation/Messages/usePendingConfirmationsRecovery.ts`,
`AionCore/crates/aionui-session/src/backend/mod.rs`,
`pending_permission_requests`). Claude and Codex direct backends use their
own native approval wires (`can_use_tool` control requests, app-server
approval/elicitation requests) mapped into the same permission event and
confirmation flow, with ACP's clean-slate backend noted in code as not yet
implementing that recovery method (`AionCore/crates/aionui-session/src/backend/mod.rs`,
`AionCore/crates/aionui-ai-agent/src/session_agent.rs`). Antigravity is
special: `agy` is always launched with `--dangerously-skip-permissions` and
AionUi writes `<workspace>/.agents/hooks.json` registering its own binary as
a `PreToolUse` hook for every tool; `agy` runs that child, which calls back to
AionCore with a per-conversation token and blocks on the user's decision,
failing closed on bad token or no backend (`AionCore/crates/aionui-ai-agent/src/antigravity_hook.rs`,
`AionCore/crates/aionui-api-types/src/antigravity_hook.rs`,
`AionCore/crates/aionui-session/src/backend/antigravity/argv.rs`). Permission
mode is also expressed per backend as a mode/config option or CLI flag
(`claude --permission-mode`, Codex approvals), with capabilities deciding
whether a switch takes effect now or next turn
(`AionCore/crates/aionui-session/src/capability.rs`,
`.../backend/claude_conn.rs`).

## 8. Workspaces and worktrees

Each conversation is bound to exactly one directory stored as
`extra.workspace`. If the client supplies a workspace it is validated and
canonicalized; otherwise AionCore creates
`{data_dir}/conversations/YYYY/MM/DD/{label}-temp-{id}/` and records it
(`AionCore/crates/aionui-conversation/src/service.rs`, `create`). All agent
spawns use that directory as cwd/workspace (`AionCore/crates/aionui-ai-agent/src/factory/acp.rs`,
`.../factory/aionrs.rs`, `.../backend/antigravity/argv.rs`). Projects and
folders are separate bindings for the file explorer and source-control panel,
with containment checks for file operations
(`AionCore/crates/aionui-project/src/service.rs`, `.../containment.rs`,
`AionCore/crates/aionui-db/migrations/028_project_bind.sql`).
There is no automatic worktree creation or per-session checkout anywhere:
grep for `worktree` finds creation only in tests of the Git provider; the
production code merely discovers linked Git worktrees and groups them under
their primary repository in the source-control UI
(`AionCore/crates/aionui-project/src/scm/git_provider.rs`,
`.../scm/types.rs`, `packages/desktop/src/renderer/pages/conversation/SourceControl/scmRepoTree.ts`).
Parallel conversations can therefore run simultaneously in the same
workspace, and isolation between them is left to the user picking different
folders.

## 9. Testing

AionCore has roughly 9,300 `#[test]`/`#[tokio::test]` attributes, 201
integration-test files, and 40-plus end-to-end route test files
(`AionCore/crates/aionui-app/tests/`). Integration and E2E tests use a real
in-memory SQLite database initialized through `init_database_memory` and the
full Axum router via `tower::ServiceExt`, with mocks only at dependency seams
(`AionCore/ARCHITECTURE.md`,
`AionCore/crates/aionui-app/tests/common/mod.rs`,
`AionCore/crates/aionui-app/tests/conversation_e2e.rs`). Agent interaction is
tested at several levels without live CLIs: the conversation E2E tests inject a
mock `IWorkerTaskManager` whose `AgentInstance::Mock` emits scripted stream
events, approves confirmations, and records mid-turn deliveries
(`AionCore/crates/aionui-app/tests/agent_integration_e2e.rs`,
`.../midturn_e2e.rs`); the session crate replays recorded CLI NDJSON fixtures
through a duplex-backed `FakeAgentIo` with gated stdout segments to model
multi-turn and permission round-trips, and has 12 recorded Claude fixtures
(end-of-turn, tools, thinking, errors, workflow, cancellation) under
`AionCore/crates/aionui-session/tests/fixtures/`
(`AionCore/crates/aionui-session/src/testing.rs`); the AI-agent crate has its
own ACP integration tests (`AionCore/crates/aionui-ai-agent/tests/acp_agent_integration.rs`).
A separately gated live Claude test also exists
(`AionCore/crates/aionui-session/tests/live_claude_model.rs`).

AionUi tests the shell: Vitest with node and jsdom projects covering packages
and `tests/unit`, `tests/integration`, `tests/regression` (519 `*.test.ts(x)`
files), plus 121 Playwright `.e2e.ts` files against one shared Electron app
instance and one worker (`vitest.config.ts`, `playwright.config.ts`, `tests/`). Agent interaction E2E
includes a fake ACP CLI fixture (`tests/fixtures/fake-acp-cli/index.js`: a
minimal JSON-RPC server for initialize, session/new, session/prompt streaming
`agent_message_chunk` updates and end_turn) and an "ACP E2E stream injector"
component that fabricates stream frames in the renderer for UI scenarios
(`packages/desktop/src/renderer/pages/conversation/platforms/acp/AcpE2EStreamInjector.tsx`).
Some conversation specs that require real Claude/Gemini installs are
explicitly skipped in the default suite (`tests/e2e/specs/acp-conversation.e2e.ts`,
`.../gemini-acp-conversation.e2e.ts`). Mobile has Jest tests for its services
and utilities (`mobile/__tests__`).

## 10. Notable ideas and weaknesses

**Worth borrowing.** (a) A daemon split into domain crates over a typed,
HTTP-free API contract crate (`aionui-api-types`) with repository traits and
per-domain `RouterState` injection is a disciplined shape for `oxd`
(`AionCore/ARCHITECTURE.md`). (b) The clean-slate session
seam — a narrow `Command` down / `SessionEnvelope` up trait, a pure reducer
for turn state, and a backend-agnostic `SessionEvent` vocabulary — makes
adding a harness independent of the state machine and testable by replaying
recorded NDJSON through a fake I/O duplex (`AionCore/crates/aionui-session/src/lib.rs`,
`.../backend/mod.rs`, `.../testing.rs`). (c) Capability descriptors
(`supports_midturn_delivery`, prompt blocks, command sets, mode switch effect)
that gate both server dispatch and UI affordances prevent dead buttons
(`AionCore/crates/aionui-session/src/capability.rs`). (d) Sanitizing tool
results at the ACP translation boundary to drop inline image base64 keeps
WebSocket frames and SQLite rows bounded (`AionCore/ARCHITECTURE.md`,
"ACP Tool Output Sanitization"). (e) Startup recovery of stale `work` rows
and the fail-closed external approval hook with per-conversation tokens are
small robustness measures
(`AionCore/crates/aionui-conversation/src/startup_recovery.rs`,
`AionCore/crates/aionui-ai-agent/src/antigravity_hook.rs`). (f) The
conversation model — one workspace per conversation, assistant snapshots
freezing model/mode/skills/MCP at creation, fork with a persisted backend
session anchor, and per-turn ids on stream frames — is a useful data
checklist (`AionCore/crates/aionui-db/migrations/001_initial_schema.sql`,
`AionCore/crates/aionui-conversation/src/service.rs`).

**Worth avoiding.** (a) AionCore carries two whole agent stacks during a long
"strangler" migration: the legacy `AcpAgentManager` plus the new
`SessionBackend` path, duplicated event types (`AgentStreamEvent` vs
`SessionEvent`), and documented gaps such as the ACP session backend missing
pending-permission recovery (`AionCore/crates/aionui-session/src/backend/mod.rs`,
`.../aionui-ai-agent/src/factory/acp.rs`). Commit to one seam from the start. (b) The transport is a per-user firehose: every event goes to all of that
user's WebSocket connections, with no per-session subscription, sequence, or
replay, and both the event bus and per-connection channel drop frames under
lag or backpressure, so a reconnect can silently miss deltas until the frontend
re-fetches conversation, messages, and confirmations separately
(`AionCore/crates/aionui-app/src/router/routes.rs`,
`AionCore/crates/aionui-realtime/src/manager.rs`,
`packages/desktop/src/common/adapter/httpBridge.ts`). Ox's daemon should give
each session a cursor-replayable event stream. (c) State is spread across in-memory task maps, a
mutex-guarded runtime-state struct, SQLite rows, and frontend caches, with
many race patches (deferred cancels, once-per-turn logging, stale-row
recovery, lease renewal) (`AionCore/crates/aionui-conversation/src/runtime_state.rs`,
`.../service.rs`, `.../startup_recovery.rs`). Ox's rule that a session's
state is owned by its goroutine is the antidote; do not mirror this split.
(d) Parallel work has no worktree isolation: every conversation in a folder
shares it, and worktrees are read-only SCM display
(`AionCore/crates/aionui-conversation/src/service.rs`,
`AionCore/crates/aionui-project/src/scm/git_provider.rs`). (e) Input during a
turn is unimplemented for most harnesses: ACP, Antigravity, and aionrs return
409 while busy, forcing cancel-and-reprompt with a 15-second kill watchdog;
steering exists only for Claude/Codex direct sessions
(`AionCore/crates/aionui-conversation/src/service.rs`,
`.../aionui-session/src/capability.rs`). (f) The desktop `--local` mode disables JWT,
CSRF, and CORS enforcement entirely, relying on binding to loopback
(`AionCore/ARCHITECTURE.md` local mode; `packages/web-host/src/backend-launcher.ts`);
that is a wide local trust boundary any local process can drive.
