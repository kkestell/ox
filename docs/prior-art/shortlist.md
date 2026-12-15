# Prior-art shortlist: open-source multi-harness agent orchestration UIs

Metrics were read from the GitHub REST and GraphQL APIs on 2026-12-14. "Commits
(90d)" counts commits on the default branch since 2026-09-15. "Contributors"
includes anonymous contributors. "Release downloads" sums asset download counts
over the latest 100 releases. Auto-updaters fetch release assets such as
`latest-mac.yml` on every update check, so this figure overstates installs.
Treat it as a rough signal, and compare projects mainly by stars and commits.

Candidates came from three curated lists, which were read in full: 990
repositories from
[1shiharat/awesome-agent-clients](https://github.com/1shiharat/awesome-agent-clients),
[bradAGI/awesome-cli-coding-agents](https://github.com/bradAGI/awesome-cli-coding-agents),
and
[MarlBurroW/awesome-agent-orchestrators](https://github.com/MarlBurroW/awesome-agent-orchestrators).
Additional candidates came from
[agent-orchestrators.com](https://agent-orchestrators.com/) and web searches.
Every candidate was ranked by stars, and the top of the list was then
classified by hand.

## Top 5

| # | Project | Stars | Forks | Contributors | Commits (90d) | Last push | Release downloads | Language |
| - | ------- | ----: | ----: | -----------: | ------------: | --------- | ----------------: | -------- |
| 1 | [Orca](https://github.com/stablyai/orca) | 182,829 | 11,784 | 1,115 | 21,869 | 2026-12-14 | 173.8M | TypeScript |
| 2 | [T3 Code](https://github.com/pingdotgg/t3code) | 100,619 | 16,956 | 1,691 | 15,528 | 2026-12-14 | 15.9M | TypeScript |
| 3 | [herdr](https://github.com/herdrdev/herdr) | 55,490 | 4,469 | 91 | 218 | 2026-12-05 | 2.77M | Rust |
| 4 | [AionUi](https://github.com/iOfficeAI/AionUi) | 34,853 | 3,660 | 122 | 14 | 2026-11-05 | 0.77M | TypeScript |
| 5 | [cmux](https://github.com/manaflow-ai/cmux) | 29,184 | 2,742 | 271 | 8,042 | 2026-12-14 | 29.8K | Swift |

### 1. Orca — `stablyai/orca`

- Stack: Electron desktop app (`electron.vite.config.ts`; `src/main`,
  `src/preload`, `src/renderer`), a daemon (`src/main/orcad`,
  `src/main/daemon`), a remote server mode, a CLI, and a mobile app
  (`mobile/`).
- Harnesses: Claude Code, Codex, Gemini CLI, OpenCode, Pi, Grok, Antigravity,
  Amp, Cursor, Copilot, Goose, Kiro, Kimi, Qwen Code, Cline, Droid, Hermes, and
  generic ACP agents. `src/main` holds a directory per provider, plus `acp`,
  `native-chat`, `pty`, and `provider-process`.

Orca is the most popular project in the field by a wide margin. It runs agent
CLIs in parallel Git worktrees and shows each one either as a native chat or as
the raw terminal, and a conversation can move between the two views. It adds
diff review with line notes that go back to the agent, commit and pull request
drafting, and a mobile companion that pings the user when an agent needs them.
"Orca Bots" accept tasks from Slack, Linear, or GitHub and run on the user's
own subscriptions. Agents keep running on a paired remote server or SSH host
while the laptop sleeps. The breadth of its provider adapters, its daemon
split, and its chat/terminal duality make it the widest reference for how a
mature product drives many harnesses. Its size (more than 20,000 commits in 90
days) means the mapper must focus on the agent, daemon, and transport layers.

### 2. T3 Code — `pingdotgg/t3code`

- Stack: TypeScript monorepo (pnpm, Effect; `tsconfig.effect.json`). It holds
  `apps/server`, `apps/web`, `apps/desktop`, `apps/mobile`, `apps/cli`, and
  shared `packages/`, plus `native/` and `.cargo`.
- Harnesses: Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi,
  Muse Code, fx, and any ACP agent (`docs/user/providers-acp.md`).

T3 Code is the closest popular match to Ox's shape: one server runs the agents
on the user's machine, and the desktop, web, iOS, and Android clients all show
the same threads. It lets the user change models mid-thread and hand a task
from Claude to Codex. Each thread can work in its own worktree, with diff
review, commit, push, and pull request from the UI. Remote access works over
LAN, Tailscale, or its own relay. It documents permission modes
(`docs/user/permission-modes.md`) and treats a dropped frame as a bug. Its
server/client protocol, thread persistence, and mobile approval flow are the
most direct prior art for `oxd` and its native clients.

### 3. herdr — `herdrdev/herdr`

- Stack: one Rust binary (`Cargo.toml`, `crates/`, `src/`), with a background
  server and a terminal client. `src/server`, `src/client`, `src/ipc.rs`,
  `src/protocol`, `src/persist`, `src/pty`, `src/detect`, `src/remote`, and
  `src/worktree.rs`.
- Harnesses: any terminal agent. It documents Claude Code, Codex, Cursor,
  OpenCode, and Grok. Agent state detection is driven by manifests in
  `src/detect`.

herdr is a Rust terminal multiplexer built for coding agents. It owns each
agent's PTY in a background server, so work survives a closed client or a
dropped SSH connection, and it restores the layout after a restart. It marks
every pane working, blocked, or idle, says when an agent needs an answer, and
combines local and SSH machines into one agent list. Agents can drive herdr
themselves through a CLI and socket API to spawn panes, prompt each other, and
wait until another agent is blocked. It is the only top-five project written in
Rust with a daemon/client split, which makes its server, IPC protocol,
persistence, and PTY handling the most directly reusable reference for the
rewrite. It drives agents through terminals rather than structured protocols,
so it shows the cost of that choice too.

### 4. AionUi — `iOfficeAI/AionUi`

- Stack: Electron and TypeScript desktop app with a WebUI and a mobile client
  (`packages/`, `mobile/`, `Dockerfile`), Vitest and Playwright tests. A Rust
  core lives in a sibling repository,
  [iOfficeAI/AionCore](https://github.com/iOfficeAI/AionCore) (137 stars).
- Harnesses: a built-in agent plus external CLI agents: Claude Code, Codex,
  Qwen Code, Gemini CLI, OpenCode, Cursor Agent, Hermes, OpenClaw, and more,
  most through ACP.

AionUi is a "cowork" desktop app that puts a built-in agent and dozens of
external CLI agents behind one chat interface, with remote access through a
WebUI and messaging bots (Telegram, Lark, DingTalk, WeChat) and cron-scheduled
unattended runs. It is the most popular ACP client in the field, so it shows
how one UI normalizes many agents over ACP and where ACP falls short. Its
commit rate has dropped (14 commits in 90 days, last on 2026-11-05), and its
latest release is from 2026-09-09. Part of its engine has moved to AionCore,
so the mapper should note what lives there.

### 5. cmux — `manaflow-ai/cmux`

- Stack: native macOS app in Swift and AppKit on libghostty (`Sources/`,
  `cmux.xcodeproj`, `ghostty/`), a SwiftUI iOS app (`ios/`), a CLI and socket
  API (`CLI/`), a remote daemon (`daemon/remote`), and a TypeScript agent chat
  sidecar (`agent-chat/`, with `harness-contract.ts` and `adapters/`).
- Harnesses: any terminal agent. It has hook integrations for Claude Code and
  Codex and a Claude Code teams mode. The chat sidecar runs Claude Code, Codex,
  Pi, and others.

cmux is a Ghostty-based macOS terminal with vertical tabs, notification rings
when an agent needs attention, an in-app scriptable browser, SSH workspaces,
and a CLI and socket API for automation. Beyond the terminal, it now ships a
chat view that drives agent CLIs through a harness contract or renders a
running terminal agent as a chat, and an iOS app that pairs with the Mac. It is
the only top-five project with a native AppKit Mac client and a SwiftUI iOS
client, the pair Ox's rewrite plans, so its pairing, transport, and
notification design deserve a close read.

## Runners-up

| Project | Stars | Commits (90d) | Last push | Reason it missed the cut |
| ------- | ----: | ------------: | --------- | ------------------------ |
| [paperclipai/paperclip](https://github.com/paperclipai/paperclip) | 121,921 | 5,116 | 2026-12-14 | Out of scope. It assigns business goals to autonomous agents woken by heartbeats ("If OpenClaw is an employee, Paperclip is the company"). It has no interactive sessions to steer. |
| [BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban) | 28,995 | 42 | 2026-12-05 | Sixth by stars. Its README announces that it is sunsetting. Its Rust executor layer is still worth a look. |
| [getpaseo/paseo](https://github.com/getpaseo/paseo) | 28,058 | 2,292 | 2026-12-14 | Seventh by stars, about 1,100 behind cmux. Its architecture is the closest to Ox in the field: a self-hosted daemon drives nine or more agents for desktop, mobile, web, and CLI clients. It is the first candidate for a sixth report. |
| [slopus/happy](https://github.com/slopus/happy) | 25,077 | 3,293 | 2026-12-14 | Eighth by stars. Mobile and web client for Claude Code, Codex, and Grok through a relay. |
| [winfunc/opcode](https://github.com/winfunc/opcode) | 22,501 | 19 | 2026-11-06 | Single harness (Claude Code). Last release 2025-08-31. |
| [ParadevAI/Paradev](https://github.com/ParadevAI/Paradev) | 17,428 | 2,353 | 2026-12-14 | Below the cut on stars. Electron app, one worktree per task, 20+ CLIs. |
| [OrchestratorInc/agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator) | 15,847 | 2,693 | 2026-12-14 | Below the cut on stars. Desktop and phone app that supervises fleets of agents from task to merged pull request. |
| [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) | 15,010 | 158 | 2026-12-10 | Below the cut on stars. Web UI over Claude Code, OpenCode, Cursor CLI, and Codex. |
| [humanlayer/humanlayer](https://github.com/humanlayer/humanlayer) | 13,045 | 139 | 2026-12-06 | Below the cut on stars. Multiplayer coding agent workspace. |
| [different-ai/openwork](https://github.com/different-ai/openwork), [openchamber/openchamber](https://github.com/openchamber/openchamber) | 24,777; 13,733 | — | 2026-12-14 | Single harness (OpenCode). |
| [omnigent-ai/omnigent](https://github.com/omnigent-ai/omnigent) | 11,804 | 4,973 | 2026-12-14 | Below the cut on stars. A framework and meta-harness more than a UI. |
| [smtg-ai/claude-squad](https://github.com/smtg-ai/claude-squad) | 8,975 | 1 | 2026-11-13 | Below the cut on stars. Development has nearly stopped. |
| [generalaction/emdash](https://github.com/generalaction/emdash) | 6,374 | 1,840 | 2026-12-13 | Below the cut on stars. Electron app with worktrees, 23 CLI providers, and SSH. |
| [agent-of-empires/agent-of-empires](https://github.com/agent-of-empires/agent-of-empires) | 5,508 | 1,441 | 2026-12-14 | Below the cut on stars. Rust TUI and web UI over tmux and worktrees. |
| [coder/xum](https://github.com/coder/xum), [stravu/crystal](https://github.com/stravu/crystal) | 2,083; 3,133 | — | 2026-12-14; 2026-02-26 | Below the cut on stars. Crystal is unmaintained (renamed Nimbalyst, last push in February). |
| [batrachianai/toad](https://github.com/batrachianai/toad), [coder/agentapi](https://github.com/coder/agentapi), [21st-dev/1code](https://github.com/21st-dev/1code) | 3,532; 1,491; 5,551 | — | 2026-05-26; archived; archived | Not maintained: no commit in 90 days, or archived. |
| [zed-industries/zed](https://github.com/zed-industries/zed) | 96,856 | — | 2026-12-14 | A code editor whose ACP agent panel is one feature among many, not an orchestration UI. |
| Agent CLIs: [openai/codex](https://github.com/openai/codex), [earendil-works/pi](https://github.com/earendil-works/pi), [google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli), [openclaw/openclaw](https://github.com/openclaw/openclaw), and similar | — | — | — | Harnesses, not UIs that orchestrate harnesses. |
