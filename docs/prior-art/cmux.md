# cmux architecture

Read at commit `a9a87006b651484d24c570f1aaea30cbc3c8b786` (14 Dec 2026), shallow clone (`--depth 200`, no submodules), excluding `ghostty/` and `vendor/`. Paths below are relative to the cmux repository root.

## 1. Overview

cmux is a Ghostty-based macOS terminal with vertical tabs, notifications, and workspaces for people running many coding agents in parallel. It is a native Swift + AppKit app linking libghostty for rendering, not a Ghostty fork: agents are ordinary CLIs in PTYs, with hooks and a socket API layered on top (`README.md`, `docs/start-here.md`). Around the Mac app sit a Swift CLI, a Bun/TypeScript "Agent Chat" sidecar with React UI, a SwiftUI iOS client, a Go SSH-workspace daemon, Rust sidecars, and a separate Rust TUI multiplexer (`cmux-tui`). CI, cloud services, and workers make it a large monorepo (`CLAUDE.md`, `docs/start-here.md`).

Stack and rough size from `find`/`wc -l` (excluding `.git`, `ghostty/`, `vendor/`):

- **Swift** ~2.72M lines: `Sources/` 2,779 files / 637k; `Packages/` 9,416 files / 1.31M; `CLI/` 267 files / 122k; `cmuxTests/` 1,332 files / 565k; `ios/` 85 files / 32k.
- **TypeScript/TSX** ~550k lines; `agent-chat/` non-test is 15.2k lines, `agent-chat/server.ts` alone 2,614 lines.
- **Rust** ~560k lines, mostly `cmux-tui/` (546k), plus `Native/` helpers such as `Native/DiffSidecar` and `CommandPaletteNucleoFFI` (`cmux-tui/README.md`, `Native/`).
- **Go** ~109k lines, `daemon/remote/` 32k (`daemon/remote/README.md`); **Python/shell** ~520k/~82k, mostly scripts and tests. **Docs** 225 files.

The Mac app has 64 Swift packages under `Packages/macOS/` and iOS 33 under `Packages/iOS/` (`Packages/macOS/`, `Packages/iOS/`).

## 2. Processes and components

The runtime is a set of cooperating processes around one main-thread-owned Mac app:

- **`cmux.app`** (Swift/AppKit, 846 files importing AppKit) owns windows, workspaces, panes, terminal surfaces, the browser, session snapshots, the control socket, mobile host, Feed, and hook state (`README.md`, `Sources/`, `Sources/TerminalController.swift`).
- **`cmux` CLI + `cmux hooks`** are short-lived Swift processes. They connect to the app's Unix-domain control socket using newline-delimited JSON, v1 text commands or v2 `{"id","method","params"}` frames (`docs/cli-contract.md`, `CLI/CLISocketPathResolver.swift`, `Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Wire/ControlRequest.swift`). Agent hooks and the Claude wrapper invoke the CLI, and the CLI is injected into terminal environments as `CMUX_BUNDLED_CLI_PATH` (`docs/agent-hooks.md`, `Sources/RemoteInteractiveShellBootstrapBuilder.swift`).
- **Agent CLIs** (`claude`, `codex`, `opencode`, `pi`, etc.) run in terminal PTYs spawned by the app via libghostty, or are spawned as children by the agent-chat sidecar (`agent-chat/adapters/`). Hook processes they invoke report back through the CLI and socket (`docs/agent-hooks.md`, `docs/feed.md`).
- **`agent-chat` sidecar** is a Bun server launched by the app on loopback with an unguessable token prefix; it writes `{port,pid,protocolVersion}` to a state file so the app can open `http://127.0.0.1:<port>/<token>/`, and serves a React bundle, REST endpoints, and `/ws` (`agent-chat/README.md`, `agent-chat/server.ts`, `Sources/AppDelegate+AgentChat.swift`).
- **iOS app** is SwiftUI over shared Swift packages (`CMUXMobileCore`, `CmuxMobileShell`, `CmuxIrxTransport`, `CmuxIrohTransport`) with no Rust/Iroh/Zig dependency linked into the shell; it reaches the Mac through Iroh QUIC by default, with a legacy Tailscale TCP framed-RPC path (`ios/README.md`, `docs/iroh-app-transport-architecture.md`, `docs/ios-swift-mobile-plan.md`).
- **`cmuxd-remote`** (Go) is uploaded over SSH and speaks NDJSON RPC over `serve --stdio`, keeping persistent PTY slots in a per-user Unix-socket daemon and relaying CLI commands over a reverse SSH forward with HMAC auth (`daemon/remote/README.md`, `docs/remote-daemon-spec.md`).
- **`cmux-tui`** is a separate Rust multiplexer with a daemon, `cmux.protocol/2`, and `$TMPDIR/cmux-tui-<uid>/<session>.sock` sockets (`cmux-tui/README.md`).

```mermaid
flowchart LR
  subgraph Mac["cmux.app (Swift/AppKit + libghostty)"]
    UI[Workspaces, panes, terminals, browser]
    CS[Control socket server]
    MH[Mobile host]
    FB[Feed / notifications]
  end
  CLI[cmux CLI / cmux hooks] -->|Unix socket NDJSON v1/v2| CS
  CS --> UI
  UI -->|PTY| Agents[Agent CLIs]
  Agents -->|hooks via wrapper/config| CLI
  UI -->|browser surface or WS| Sidecar[agent-chat Bun server]
  Sidecar -->|stdio stream-json / JSON-RPC / ACP| Agents2[Agent CLIs]
  Agents2 --> Transcripts[Agent JSONL transcripts]
  Sidecar -->|tail JSONL| Transcripts
  HookStore[~/.cmuxterm/*-hook-sessions.json] --> MH
  CLI --> HookStore
  Phone[iOS app] <-->|Iroh QUIC framed JSON-RPC + lanes| MH
  CS <-->|SSH stdio NDJSON| Remote[cmuxd-remote Go daemon]
  Remote --> RPTY[Remote PTYs]
```

Module layout: `Sources/` is a flat tree of ~1,600 top-level entries, mostly feature-per-file extensions (`AppDelegate+AgentChat.swift`, `TerminalController+MobileChat.swift`); `CLI/` is 251 mostly flat `CMUXCLI+*.swift` files; `Packages/macOS/` holds `CmuxControlSocket`, `CmuxMobileHost`, `CmuxTerminal`, `CmuxAgentSessionStore`, `CmuxWorkspaces`, `CmuxAgentJournal`; `Packages/Shared/` holds protocol code (`CMUXMobileCore`, `CmuxAgentChat`, `CmuxIrxTransport`, `CmuxIrohTransport`, `CmuxTerminalClient`); `agent-chat/` splits `server.ts`, `types.ts`, `catalog.ts`, `adapters/`, and React `src/`; `ios/` has the app plus `cmuxPackage` (`Packages/macOS/`, `Packages/Shared/`, `agent-chat/`, `ios/`).

## 3. Driving agents

The native Mac path does **not** drive agents over a structured protocol. Agents are ordinary interactive CLIs in a PTY; cmux injects hooks into each agent's own configuration and consumes their hook events for state, notifications, and restore (`docs/agent-hooks.md`). Claude Code uses a wrapper (`cmux-claude-wrapper`) injecting hooks via `--settings`; other agents get their config files rewritten (`~/.codex/hooks.json`, OpenCode/Pi plugins or extensions) by `cmux hooks setup` (`docs/agent-hooks.md`, `Resources/shell-integration/`, `CLI/CMUXCLI+AgentHookDefinitions.swift`). Hook surface resolution uses explicit flags, inherited `CMUX_SURFACE_ID`/`CMUX_WORKSPACE_ID`, then tty-to-surface or process-tree lookup (`docs/agent-session-tracking-spec.md`). Hooks write `~/.cmuxterm/<agent>-hook-sessions.json` with session ID, workspace, surface, cwd, pid, status, and sanitized launch command (`docs/agent-hooks.md`, `CLI/cmux.swift`).

The "terminal as chat" view avoids a second agent process: it locates the running Claude/Codex session from the hook stores, tails the agent's own JSONL transcript, normalizes lines with `adapters/transcript.ts`, and renders `AgentEvent`s; prompts go to the terminal as bracketed paste + submit via the `mobile.chat.send` RPC, and stop sends Esc (`agent-chat/README.md`, `agent-chat/adapters/transcript.ts`, `agent-chat/transcript-sources.ts`, `Sources/TerminalController+MobileChat.swift`).

The standalone `agent-chat` sidecar instead spawns agents and has four adapters (`agent-chat/README.md`, `agent-chat/server.ts`):

| Adapter | Launch | Wire | Parsing |
| --- | --- | --- | --- |
| Claude (`adapters/claude.ts`) | persistent `claude -p --input-format stream-json --output-format stream-json --include-partial-messages --verbose` | NDJSON stdin/stdout; `control_request`/`control_response` for options, interrupt, model listing | `system/init`, `stream_event` deltas, `assistant` tool_use, `user` tool_result, `result` |
| Codex (`adapters/codex.ts`) | one shared `codex app-server`; `thread/start` or `thread/resume` per session | JSON-RPC 2.0 over NDJSON | `item/agentMessage/delta`, reasoning deltas, `item/started|completed`, `turn/completed`; handles server requests |
| Pi (`adapters/pi.ts`) | persistent `pi --mode rpc` (with `--session`/`--fork`) | JSON-line requests with ids: `get_available_models`, `set_model`, `prompt`, `steer`, `abort` | `message_update` deltas, `tool_execution_start/end`, `agent_settled`, `error` |
| ACP (`adapters/acp.ts`) | `opencode acp`, `gemini --experimental-acp`, `goose acp`, `cursor-agent acp` | JSON-RPC over NDJSON: `initialize`, `session/new`, `session/prompt`, `session/update`, `session/cancel` | `session/update` notifications; answers `session/request_permission`; unknown requests get `-32601` |

Everything normalizes to one discriminated union, `AgentEvent` (user, delta, assistant, thinking, tool-start/end, plan, status, done, error, options, commands, files-changed, routing, meta, agent-message), and adapters implement `Adapter` (`send`, `stop`, `dispose`, `setOption`, optional option/command/fork methods) against a `SessionCtx` carrying `events`, `internal`, `emit`, `setStatus` (`agent-chat/types.ts`). Runtime options are `SessionOption[]` emitted as `options` events rendered generically; the server merges a remote model catalog from `cmux.com` with binary-probed models (`agent-chat/README.md`, `agent-chat/catalog.ts`).

## 4. Input during a turn

The sidecar's `sendPrompt` always emits `routing` and queues nothing itself. For adapters whose `attributionMode` is `current-turn` (Codex and Pi when a turn is active), the follow-up is attached to the active turn generation and no new turn is started; otherwise a new generation is opened and a git dirty baseline is captured concurrently (`agent-chat/server.ts`, `agent-chat/adapters/pi.ts`).

- **Claude**: a second send writes another `user` message into the persistent stream-json stdin; `activeTurns`/`activeGenerations` retain several outstanding turns; `stop` sends `control_request` `{subtype:"interrupt"}` (`agent-chat/adapters/claude.ts`, `agent-chat/test/claude-active-turn.test.ts`).
- **Codex**: if a turn is active, `turn/steer` with `expectedTurnId` (waiting up to 5s for the turn ID if `turn/started` has not arrived); otherwise `turn/start`. Stop sends `turn/interrupt` (`agent-chat/adapters/codex.ts`, `agent-chat/test/codex-route.test.ts`).
- **Pi**: sends `{type:"steer"}` while a turn is active, else `{type:"prompt"}`; stop writes `{type:"abort"}`; a turn is considered finished only on `agent_settled` (`agent-chat/adapters/pi.ts`).
- **ACP**: has no mid-turn steer, so sends are serialized behind the previous `session/prompt` promise; stop sends `session/cancel` and bumps a cancelled sequence so queued turns settle as cancelled (`agent-chat/adapters/acp.ts`).
- **Terminal/transcript view**: the prompt is typed into the terminal's own TUI as bracketed paste + submit, and interrupt sends Esc or Ctrl-C; the harness's TUI decides whether to queue, steer, or interrupt (`agent-chat/adapters/transcript.ts`, `Sources/TerminalController+MobileChat.swift`).

Separately, cmux agent-to-agent messages go through hooks, never keystrokes: Claude wakes idle sessions, Codex attaches the message at its next prompt or continues a stopping turn, and delivery holds while a prompt is open (`docs/agent-messages.md`).

## 5. Session state and persistence

There are two session worlds. The native Mac world keeps an authoritative `AgentChatSessionRecord` per surface (session ID, agent kind, workspace ID as attribute, **surface ID as binding key**, transcript path, state, pid, version), fed by hooks, with process-exit and transcript corroboration as backstops (`Packages/macOS/CmuxMobileHost/Sources/CmuxMobileHost/AgentChat/AgentChatSessionRecord.swift`, `docs/agent-session-tracking-spec.md`). Surface IDs are persisted and reused on restore while workspace IDs are regenerated, so bindings key on the surface (`docs/agent-session-tracking-spec.md`). The hook session store at `~/.cmuxterm/<agent>-hook-sessions.json` holds the sanitized launch command used to rerun the agent's native `--resume`/`resume`/`--session` command on app relaunch (`docs/agent-hooks.md`, `CLI/cmux.swift`). The app's window/workspace/panel snapshot is written asynchronously every 8s by `SessionSnapshotPersistenceWriter` on a serial queue, with caps on windows, workspaces, panels, and scrollback (`Sources/SessionPersistence.swift`, `Sources/SessionSnapshotPersistenceWriter.swift`).

Transcript state is rebuilt from the agents' own JSONL files. `AgentChatTranscriptTailer` is an actor that backfills at most 2,000 lines, caches at most 4,000 messages, sets `seq` to the absolute transcript line index, watches the file with a 200ms throttle, detects inode replacement and resets the seq space, and serves paged history with `hasMore` (`Packages/macOS/CmuxMobileHost/Sources/CmuxMobileHost/AgentChat/AgentChatTranscriptTailer.swift`). Live updates are framed as `ChatSessionEvent`: `appended`, `updated`, `stateChanged`, `descriptorChanged`, `sessionRemoved`, `terminalBlocks`, `streamingProse` (a screen-scraped preview until the JSONL line lands), and `reset` (`Packages/Shared/CmuxAgentChat/Sources/CmuxAgentChat/Wire/ChatSessionEvent.swift`). Even ended sessions are retained as records rather than deleted (`docs/agent-session-tracking-spec.md`).

The standalone sidecar is memory-only: sessions live in a `Map` with an event log capped at 5,000 events (older events replaced by a truncation status); only the port/pid state file and model-catalog cache touch disk (`agent-chat/server.ts`, `agent-chat/catalog.ts`). Terminal-chat sessions get IDs `t-<agent session id>` and re-resolve from hook stores after a sidecar restart; ordinary sidecar sessions do not survive a restart (`agent-chat/README.md`, `agent-chat/server.ts`). Audit streams are append-only JSONL (`~/.cmuxterm/events.jsonl`, `~/.cmuxterm/workstream.jsonl`) with in-memory rings and process-local `seq`/`boot_id` (`docs/events.md`, `docs/feed.md`).

Client restore:

- **Sidecar WebSocket**: the client reconnects every 800ms with a 15s response deadline; on open it sends `hello` and `subscribe`, and the server answers `history` then live `event`s (`agent-chat/src/connection.ts`, `agent-chat/server.ts`).
- **iOS**: pull is authoritative and push is a hint carrying a version. On reconnect, foregrounding, or a version gap the client fetches `mobile.chat.sessions`/`mobile.chat.session` and folds the result through the same version-gated upsert; workspace lists use `mobile.sync.fetch` with `epoch`/`rev` cursors and tombstones, and a gap falls back to a snapshot (`docs/agent-session-tracking-spec.md`, `docs/mobile-state-sync-v2.md`, `Packages/iOS/CmuxMobileShell/Sources/CmuxMobileShell/MobileChatEventSource.swift`).

## 6. Client protocol

There are four transports:

1. **CLI control socket**: Unix socket; v1 text and v2 JSON-lines requests `{"id","method","params"}` answered per line (`Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Wire/ControlRequest.swift`, `docs/cli-contract.md`). Blocking methods such as `feed.push` run on a client worker pool so one waiting hook cannot stall the socket (`Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Server/ControlClientWorkerPool.swift`, `Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Wire/ControlCommandExecutionPolicy.swift`). `events.stream` takes over the connection and streams newline JSON `ack`, `event`, and `heartbeat` frames with monotonic `seq`, `boot_id`, replay from `after_seq`, and a `resume.gap` flag; no other commands may be sent after it (`docs/events.md`).
2. **agent-chat HTTP/WebSocket**: loopback HTTP with optional token path prefix and Host/Origin checks; REST `/api/sessions` (POST creates a session with optional first prompt, GET lists) and `/api/theme` (`agent-chat/server.ts`). WebSocket `/ws` exchanges JSON: server frames include `hello`, `sessions`, `session-created`, `history`, `event`, `session-status`, `options-list`, `file-diff`, `theme`; client ops include `start`, `send`, `subscribe`, `stop`, `set-option`, `fork`, `handoff`, `list-options`, `list-commands`, `list-files`, `get-file-diff`, `delete` (`agent-chat/server.ts`, `agent-chat/src/session.ts`). Streaming deltas are simply `AgentEvent`s: adapters `emit({kind:"delta"})`, the server appends to `sess.events` and broadcasts `{kind:"event",sessionId,evt}` to subscribed sockets; `done` waits for the git baseline diff producing `files-changed`, and an out-of-order insertion re-broadcasts `history` (`agent-chat/server.ts`).
3. **iOS framed RPC**: length-prefixed JSON frames (4-byte header, 8MB max, batch-decoded) carrying `{id,method,params,auth}` requests and `{id,ok,result}` or `{id,ok:false,error:{code,message,data}}` responses (`Packages/Shared/CMUXMobileCore/Sources/CMUXMobileCore/MobileSyncProtocol.swift`, `Sources/Mobile/MobileHostRPC.swift`). It runs over Iroh QUIC as separate control/event/terminal/artifact lanes, with per-surface event lanes gated by `mobile.events.subscribe` (`docs/iroh-app-transport-architecture.md`, `Packages/Shared/CmuxIrxTransport/Sources/CmuxIrxTransport/IrxEventLaneIO.swift`). Topics such as `chat.message` push `ChatSessionEventFrame`s; `mobile.chat.*` handles sessions, history pages, send, interrupt, answer, and artifacts (`Packages/iOS/CmuxMobileShell/Sources/CmuxMobileShell/MobileChatEventSource.swift`, `Sources/TerminalController+MobileChat.swift`). `mobile.sync.fetch`/`mobile.sync.delta` carry versioned workspace/group records (`docs/mobile-state-sync-v2.md`).
4. **Remote daemon**: NDJSON RPC over SSH stdio (`hello`, `pty.*`, `session.*`, `proxy.*`) (`daemon/remote/README.md`).

Pairing is a QR URL `cmux-ios://attach?v=1&payload=base64url(JSON)` holding a compact secret-free attach ticket; reachability comes from a same-account device registry, and an authenticated Iroh `EndpointID` is peer identity (`Packages/Shared/CMUXMobileCore/Sources/CMUXMobileCore/CmxAttachTicketCompactCoder.swift`, `Packages/Shared/CMUXMobileCore/Sources/CMUXMobileCore/CmxPairingQRCode.swift`, `docs/iroh-app-transport-architecture.md`).

## 7. Approvals and permissions

On the Mac app, approvals go through **Feed**, a sidebar panel and macOS notification with inline actions, fed by agent hooks. Agents pipe `PermissionRequest` / `PreToolUse` / `AskUserQuestion` to `cmux hooks feed --source <agent>`, which sends `feed.push`; `FeedCoordinator` parks the hook on a semaphore keyed by `request_id` for up to 120s. The user picks Once / Always / All tools / Bypass / Deny (or plan/question options); Feed replies via `feed.permission.reply` / `feed.question.reply` / `feed.exit_plan.reply` and the hook prints the agent-specific decision JSON to stdout (`docs/feed.md`, `Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Coordinator/Feed/ControlCommandCoordinator+Feed.swift`). On timeout the hook returns `{}` so the agent falls through to its own TUI; Codex hooks are telemetry-only because Codex runs its own auto-review first, while `cmux codex-teams` bridges Codex app-server approvals to Feed without sending a denial on timeout (`docs/feed.md`). Claude launches with `--allow-dangerously-skip-permissions` so a Feed decision can later switch to `bypassPermissions` (`docs/feed.md`).

The standalone agent-chat sidecar has no interactive approval UI. `autoApprove` defaults to `true` in both REST and WebSocket start paths; Claude uses `--permission-mode` plus `--allowedTools Bash Read Edit Write Glob Grep WebFetch WebSearch` when auto-approved, with no interactive `can_use_tool` callback (`agent-chat/server.ts`, `agent-chat/adapters/claude.ts`). Codex requests are approved only when `approvals` is `never`, else denied and reported as status; unsupported methods get `-32601` (`agent-chat/adapters/codex.ts`). ACP `session/request_permission` auto-answers from the toggle, picking `allow_always`/`allow_once` or a reject option, and `cancelled` if no reject exists (`agent-chat/adapters/acp.ts`). In the transcript chat view, permission prompts, questions, and pickers stay in the terminal; the view offers "Answer in terminal" plus focus, and iOS can answer a picker with `mobile.chat.answer`, injecting the option's digit key (`agent-chat/README.md`, `Sources/TerminalController+MobileChat.swift`).

## 8. Workspaces and worktrees

A **workspace** is a sidebar row containing tabs/panes/surfaces with a working directory; workspaces can be nested in groups with a designated anchor workspace (`docs/workspace-groups.md`, `Sources/Workspace.swift`). Each terminal **surface** is the durable identity: every local surface injects `CMUX_SURFACE_ID`, `CMUX_WORKSPACE_ID`, `CMUX_PANEL_ID`, and `CMUX_TAB_ID` as protected env vars, and remote bootstrap injects the same placeholders, so a hand-typed `claude` or `codex` still binds to the right surface (`docs/agent-session-tracking-spec.md`, `Sources/RemoteInteractiveShellBootstrapBuilder.swift`). Hooks resolve a surface by explicit flags, env token, tty lookup in `debug.terminals`, or process tree (`docs/agent-session-tracking-spec.md`).

Worktree isolation is **not** first-class. There is no per-workspace worktree lifecycle in the daemon; isolation is one PTY/process per surface plus its cwd. Git worktrees are orchestration only: `cmux chief dispatch --worktree <repo> --branch <name>` runs `git -C <repo> worktree add -b <branch> -- <repo>-<slug>` without a shell, then creates a workspace at that cwd (`CLI/CMUXCLI+ChiefDispatch.swift`, `docs/cli-contract.md`). A "Worktree Agents" recipe in `cmux.json` opens two agent panes in a chosen worktree, and Claude's `claude --worktree` moves are detected from hook cwd by finding the nearest `.git` entry and reported to the pane without spawning git (`CLI/CMUXCLI+DocsSettings.swift`, `CLI/CMUXCLI+ClaudeHookPaneDirectory.swift`). Codex sessions can get a per-session sandbox policy (`read-only`, `workspace-write`, `danger-full-access`) in the sidecar (`agent-chat/adapters/codex.ts`). Remote workspaces get durable PTY slots from `cmuxd-remote` (`daemon/remote/README.md`, `docs/remote-daemon-spec.md`).

## 9. Testing

- **Swift**: package tests use Swift Testing (`@Suite`/`@Test`) — 2,694 test files under `Packages/**/Tests`, plus `cmuxTests/` (1,332 files), `cmuxCLITests/` (hook CLI, timeout, quoting, dispatch, relay regressions), and `cmuxUITests/` (70 XCUITest files launching the app) (`Packages/`, `cmuxTests/`, `cmuxCLITests/CLICodexQueuedHookContractTests.swift`, `cmuxUITests/`). CI routes lanes from changed files; `cmuxUITests` never runs in full and contributors may skip app-host/UI tests (`CONTRIBUTING.md`).
- **Python end-to-end**: `tests/` and `tests_v2/` drive the real app/socket/browser and remote stdio RPC (e.g. `tests_v2/test_ssh_remote_daemon_resize_stdio.py`); much tooling is tested on Linux (`docs/start-here.md`).
- **agent-chat**: 78 files under `agent-chat/test/`, run by `agent-chat/run-tests.ts` as `bun:test` suites and standalone assertion scripts (some install DOM globals). Deterministic fake agents implement the stdio protocols (`test/fake-acp-startup.ts`, `fake-acp.ts`) for startup, cancellation, stop, and option races; unit tests assert adapter routing/turn accounting (`test/claude-active-turn.test.ts`, `test/codex-route.test.ts`) and transcript tailing/reconnect/disposal (`test/transcript*.test.ts`). `test/e2e.ts` spawns real provider CLIs over the WebSocket and only checks a `PONG` turn streams to `done`.
- **iOS/mobile**: package tests run against a fake RPC router (`Packages/iOS/CmuxMobileShell/Tests/CmuxMobileShellTests/MobileMacConnectionPoolTests.swift`), plus Iroh stream/path tests and simulator soak tooling (`ios/cmuxPackage/Tests/cmuxFeatureTests/MobileIrohStreamAndPathTests.swift`, `docs/ios-network-reliability.md`).

## 10. Notable ideas and weaknesses

Worth borrowing:

- **One normalized event union + small adapter interface, generic UI.** `AgentEvent`/`Adapter`/`SessionOption` let one React client render Claude, Codex, Pi, and every ACP agent (`agent-chat/types.ts`, `agent-chat/README.md`). Prefer native harness protocols where they carry turn, permission, and thread semantics, and one generic ACP client for the rest (`agent-chat/README.md`, `agent-chat/adapters/acp.ts`).
- **Terminal as source of truth, chat as a projection.** Tailing the agent's own JSONL with `seq` = line index and idempotent replay gives reconnectable history without a second agent process (`agent-chat/adapters/transcript.ts`, `AgentChatTranscriptTailer.swift`). The screen-scraped `streamingProse` preview is a latency bridge, not authoritative (`ChatSessionEvent.swift`).
- **Push is a hint; pull is authoritative.** Versioned records, version-gated upserts, epoch/rev deltas with tombstones, subscribe-before-fetch, and gap-to-snapshot make reconnect self-healing (`docs/agent-session-tracking-spec.md`, `docs/mobile-state-sync-v2.md`, `MobileChatEventSource.swift`).
- **Deterministic binding keyed by a durable surface ID** injected into the environment, with owned-process exit and transcript as backstops, and explicitly no title/mtime heuristics (`docs/agent-session-tracking-spec.md`).
- **Soft-wait approvals.** Blocking a hook for a bounded time and returning `{}` on timeout, letting the agent's own UI answer, avoids wedging an agent forever; Feed's decision vocabulary (Once/Always/All tools/Bypass/Deny) maps cleanly onto harness hooks (`docs/feed.md`).
- **Never pick an arbitrary allow option for deny** (`agent-chat/adapters/acp.ts`).

Avoid:

- **Several parallel session models and duplicated parsers.** Sidecar in-memory sessions, sidecar `transcript.ts`, Swift `AgentChatTranscriptService`, and Swift `AgentChatTranscriptTailer` all parse the same hook stores and JSONL; the session-tracking spec is still a draft about removing heuristics and fixing ID durability (`agent-chat/adapters/transcript.ts`, `Sources/Mobile/AgentChat/AgentChatTranscriptService.swift`, `AgentChatTranscriptTailer.swift`, `docs/agent-session-tracking-spec.md`). One session owner would delete this reconciliation.
- **In-memory-only session state with hard caps.** The sidecar loses non-transcript sessions on restart and caps replay at 5,000 events; Feed keeps a 2,000-item ring (`agent-chat/server.ts`, `docs/feed.md`).
- **Keystroke injection for prompts and approval answers.** Clearing the draft, pasting, sending Enter, and mapping option indices to digit keys assumes each harness's TUI behavior and is racy (`Sources/TerminalController+MobileChat.swift`, `agent-chat/adapters/transcript.ts`).
- **Global config mutation across ~20 agent integrations.** Installing hooks writes many agent-specific formats (JSON, nested JSON, TOML array tables, YAML, TS extensions) with per-agent env overrides, version quirks, and pinned vs ambient dispatch, which is a large maintenance surface for a rewrite to embrace (`docs/agent-hooks.md`, `CLI/CMUXCLI+AgentHookDefinitions.swift`).
- **Default-on auto-approve and broad tool allowlists in the chat sidecar** (`agent-chat/server.ts`, `agent-chat/adapters/claude.ts`).
- **Huge flat files and monorepo sprawl.** A 2,614-line `server.ts` with one message switch, 251 flat CLI files, a 1,600-entry `Sources/`, and a separate 546k-line Rust TUI/cloud fleet make the core hard to read (`agent-chat/server.ts`, `CLI/`, `Sources/`, `cmux-tui/README.md`). Worktree isolation, durable transcript/event persistence, and a versioned client protocol are gaps a Rust daemon can improve on (`docs/cli-contract.md`, `docs/events.md`).
