# Pi as a third harness

## Goal

Ox runs sessions on Claude Code and Ur. Add Pi (`pi`, the Earendil coding
agent, 1.5.2) as a third harness: the built-in configuration offers Pi models,
`oxd` offers those the user's Pi can run, the user picks one for a new session,
and gets a Pi session that streams,
takes steering prompts and messages, stops, asks for approvals in Manual and
Auto, parks and resumes, and talks to other sessions through Ox's MCP server,
like the other two.

## Related code

- `internal/agent/agent.go`, `internal/agent/tracker.go` — the `Agent` and
  `Harness` contracts and the untaken-input tracker every harness uses.
- `internal/ur/agent.go` — the closest model: one process per session, inputs
  written at once, `lostConversation`, `end`, `broke`. The Pi agent copies its
  shape.
- `internal/claude/approval.go` — Auto's routing in `oxd`: `autocheck.Check`,
  `judge`/`judged` on a goroutine delivering through `Events`, `ask`,
  `withdrawApprovals`. The Pi agent repeats this routing for Pi's `bash`.
- `internal/claude/prompt.go` — `Harness` with a `sync.OnceValues` model check
  used both at `oxd` startup and in `Start`.
- `internal/claude/plugin.go`, `internal/paths/paths.go`, `cmd/oxd/main.go` —
  files `oxd` writes at startup, harness registration (`newHarnesses`), and
  `checkConfig`.
- `internal/config/config.go` — per-harness rules: only `claude` takes
  `command`.
- `internal/autocheck/model.go` — `readOnlyTools`, which leaves read-only calls
  out of the decision model's recent actions.
- `internal/process/process.go` — line reading, exit with stderr tail,
  `Terminate`.
- `internal/server/session.go` (`start`) — the `agent.Options` every harness
  gets, including `MCP` and `Recent`. No server change is needed.
- `apple/Sources/OxKit/Wire.swift` (`urLabels`, `toolLabel`, `toolCommand`) and
  `apple/Sources/Ox/HarnessIcon.swift` — the two places Ox.app knows harness
  names.
- Prior art: `~/src/hypercube/plugins/pi/`. Pi's RPC docs:
  `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/docs/`
  (`rpc.md`, `rpc-commands.md`, `json.md`, `rpc-extension-ui.md`,
  `extensions.md`).

## Decisions

### What a live probe settled (Pi 1.5.2, recorded in `docs/harnesses/pi.md`)

- **Approval route works.** An `-e` extension's `pi.on("tool_call")` handler
  that awaits `ctx.ui.input(title, placeholder)` reaches the RPC client as
  `{"type":"extension_ui_request","id":…,"method":"input","title":…,"placeholder":…}`,
  after the call's `tool_execution_start`. The client answers
  `{"type":"extension_ui_response","id":…,"value":"…"}`; returning
  `{block:true, reason}` makes the call's `tool_execution_end` an error whose
  text is the reason, and the turn goes on.
- **Steers are taken in order as user messages.** Each `prompt` with
  `streamingBehavior:"steer"` during a run answers `disposition:"queued"`; Pi
  later delivers each one as `message_start` with `role:"user"`, one per
  assistant turn, oldest first. A run also emits a `role:"system"` message,
  which is not an input.
- **Abort keeps queued steers.** `abort` alone takes the first queued steer into
  the aborted turn and leaves the rest in Pi's queue for the next run.
  `clear_queue` then `abort` drops them all. `abort` answers after
  `agent_settled{aborted:true}`.
- **Abort waits on an open dialog.** With an approval dialog unanswered,
  `abort` never answers. The client must answer its open dialogs before
  `abort`.
- **Commands run concurrently.** Pi dispatches each stdin line at once without
  waiting for the previous command. `clear_queue` and `extension_ui_response`
  complete synchronously at dispatch, so lines written in order take effect in
  order; `prompt`'s preflight is asynchronous, so a second `prompt` written
  before the first one's response can race it.
- **Session file and resume.** `get_state` reports `sessionFile` at once; Pi
  writes it at the first `message_end` (the user message). `--session <path>`
  resumes that file from any working directory. A path that does not exist
  starts a new empty session at that path with `messageCount: 0`, silently.

### Design

- **Package `internal/pi`.** One `pi --mode rpc` process per running session,
  started in the session's directory with `--provider P --model M` (the model ID
  `P/M` split at its first `/`), `--thinking L`, `-e <Ox's extension>`,
  `--append-system-prompt <Ox's instructions>`, and `--session <token>` when
  resuming. Pi loads the user's own Pi setup: providers and logins, settings,
  extensions and packages, MCP servers, skills, and context files. The process
  is started with `SIGTERM` as its kill signal; Pi kills its tool processes on
  `SIGTERM`.
- **Ox's Pi extension** (`internal/pi/ox.js`, embedded) does two things. It
  reads `OX_PI_MCP` (JSON `{command, args:[], env, exposure:"direct"}`),
  deletes it from `process.env` so tool commands do not inherit it, and calls
  `pi.registerMcpServer("ox", …)`. Its `tool_call` handler awaits
  `ctx.ui.input("ox:tool_call", JSON.stringify({tool_name, tool_use_id, input}))`
  for every call, where `tool_use_id` is the top-level call's ID (the part of
  `toolCallId` before the first `/` for a nested call). The answer is JSON
  `{"behavior":"allow"}`, which returns nothing, or
  `{"behavior":"deny","message":m}`, which returns
  `{block:true, reason: m == "" ? "The user denied this tool call" : "The user denied this tool call: " + m}`.
  `undefined` (a cancelled dialog) blocks with `"The turn was stopped"`. The
  extension decides nothing; every rule lives in `oxd`.
- **Where the extension lives.** `oxd` writes it at startup, when the
  configuration offers `pi`, to `$XDG_DATA_HOME/ox/pi/ox.js` (`paths.Pi`, flag
  `-pi`), replacing it by rename as `claude.WritePlugin` does.
- **Approval routing in `oxd`** (`internal/pi/approval.go`), on each dialog
  titled `ox:tool_call`:
  - Ox's tools (`mcp__ox__<name>` for each name in `Options.MCP.Approved`) and
    Pi's read-only tools `read`, `grep`, `find`, `ls` are allowed at once, in
    both modes.
  - In Manual every other call is asked of the user.
  - In Auto, `bash` takes `autocheck.Check(command, workspace)`: `Run` allows,
    `Ask` asks, `Judge` goes to the decision model exactly as
    `claude.(*Agent).judge` does (goroutine, `judged` event through `Events`,
    `Recent(tool_use_id)`, withdrawn judgments cancelled). Every other call is
    allowed.
  - An approval's `Request` is `{"tool_name":…, "input":…, "tool_use_id":…}`,
    the shape Ur publishes and Ox.app decodes. Asking reports
    `requires_action`; answering the last pending one reports `running`.
  - `Approve` takes Ox.app's `{"behavior":"allow"|"deny","message"}` (other
    fields ignored, like Ur), writes the dialog's answer, and publishes
    `approval_answered`.
  - Any other dialog (`select`, `confirm`, `input`, `editor` not titled
    `ox:tool_call`), opened by the user's own extensions, is answered
    `cancelled` at once and logged through `OnError`. Fire-and-forget requests
    (`notify`, `setStatus`, …) are ignored, except `notify` of type `error`,
    which is logged. `extension_error` is logged.
- **Inputs: one `prompt` in flight.** `Send` accepts the input into the tracker
  and writes the next unwritten input when the agent is ready, no `prompt`
  response is outstanding, and Pi is not compacting. Every input is written as
  `{"id":…,"type":"prompt","message":Content,"images":[…],"streamingBehavior":"steer"}`;
  Pi starts a run when idle and queues a steer when running. Writing one at a
  time closes the preflight race and lets an interrupt know exactly which
  inputs Pi holds. `sent` counts the leading tracker inputs written to Pi and
  not yet taken.
  - `message_start` with `role:"user"` while `sent > 0` takes the oldest input
    (`tracker.Take`, `sent--`, `turn` = its ID). Other roles, and a user message
    with nothing sent, publish nothing.
  - The `prompt` response: `started` and `queued` change nothing; `handled` (an
    extension command consumed it) takes the input and reports idle unless Pi
    is in a run; `success:false` takes the input, publishes a `result` with the
    error, and reports idle unless Pi is in a run. Then the next input is
    written.
  - `compaction_start` holds writing until `compaction_end`, since Pi refuses a
    prompt during compaction.
- **Turn updates.** `agent_start` reports `running`; `message_update`
  `text_delta`/`thinking_delta` publish `text_delta`/`reasoning_delta`;
  `tool_execution_start`/`_end` without `parentToolCallId` publish `tool_use`
  (`toolName`, `args`) and `tool_result` (text blocks joined, image blocks as
  `agent.Image`, `isError`); `message_end` of an assistant message records its
  `stopReason`, `errorMessage`, and text. `agent_settled` publishes the turn's
  `result` from the last assistant message: `Interrupted` (error) when
  `aborted`, its `errorMessage` (error) when it stopped with `error`, else its
  text. It then withdraws any approvals and reports idle. A tool result that
  arrives while an abort is in flight is not published, so Ox.app shows the call
  stopped. Pi has no background tasks, so the state is never `background`.
- **Interrupt.** Drops the unwritten inputs (`tracker.DropFrom(sent)`). When the
  tracker is then idle, calls `done(nil)`. Otherwise it enters `interrupting`
  with `done` (later interrupts join it), waits for an outstanding `prompt`
  response, then answers each open `ox:tool_call` dialog `cancelled` and
  publishes `approval_cancelled` for it, cancels judgments, and writes
  `clear_queue` and `abort`. On `abort`'s response it drops the `sent` inputs
  still untaken (`DropFirst` each), calls every `done(nil)`, returns to ready,
  and writes any input sent meanwhile. This answers the request's question:
  Pi's `abort` does not drop queued steers; `clear_queue` before it does.
- **Configure** (only when idle). Permission mode is `oxd`'s and applies at
  once. A model or effort change runs `set_model` (when the model changed),
  then `set_thinking_level` (when either changed, since `set_model` picks its
  own level), then `get_state`, each written after the previous response, since
  `set_model` is asynchronous in Pi. `OnConfigured` gets the settings
  `get_state` reports, and `done` gets the first failure or a mismatch
  (`Pi selected X instead of Y`). Sends during it are held. RPC `set_model`
  does not persist Pi's defaults.
- **Startup.** `Start` launches Pi and writes `get_state`; the agent is
  `starting` and holds sends until the answer, bounded by `startupLimit` (one
  minute) through a timer event on `Events`. The answer must report the model
  `P/M` and thinking level `L`; a mismatch ends the agent with the reason. A
  timeout, or Pi exiting first, ends it with the reason and stderr, dropping the
  prompt (Failed startup behavior).
- **Resumable token = Pi's session file path.** A new conversation reports
  `get_state.sessionFile` through `OnResumable` at the first `message_end`. A
  resumed one (`--session <token>`) reports nothing new; when `get_state` shows
  `messageCount: 0`, Pi has lost it: `OnResumable("")`, terminate, and end with
  `Pi could not resume the earlier conversation; the next prompt starts a new one without its context`.
  The path, not Pi's session ID, is the token because Pi looks session IDs up
  per working directory, and a session's directory can move to the workspace
  when its worktree is gone.
- **Parking.** `Parkable` is `Idle`. `Idle` is the tracker's idle in the ready
  phase with no approval or judgment. `Stop` terminates with `killAfter` (10 s)
  and ends the agent; exit ends it with `Pi exited: …` and the stderr tail.
- **Model and effort catalog** comes from Ox's configuration, as for Ur:
  `harnesses.pi.models[]` with IDs `provider/model` and efforts from Pi's
  thinking levels `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. A
  model with no efforts runs with `--thinking off`. `pi` takes the required
  `command` (name on `PATH` or absolute path) like `claude`; it takes no
  `thinking_summaries` or `providers`.
- **Built-in Pi models** (`internal/config/default.json`, `"command": "pi"`),
  one through a ChatGPT login and Ur's three through Pi's own OpenRouter login,
  with the levels Pi 1.5.2 offers for each on this Mac (Ur's levels where Pi
  offers more). Each user sees the ones their Pi is logged in for.
  `defaults` and `titling` stay on Claude.

  | id                                             | name                       | efforts                                |
  | ---------------------------------------------- | -------------------------- | -------------------------------------- |
  | `openai-codex/gpt-6.2-sol`                     | GPT-6.2 Sol                | minimal, low, medium, high, xhigh, max |
  | `openrouter/deepseek/deepseek-v4.1-flash-1017` | DeepSeek V4.1 Flash        | low, high, max                         |
  | `openrouter/z-ai/glm-5.3-flash`                | GLM 5.3 Flash              | low, high, max                         |
  | `openrouter/meta/muse-spark-1.3-contributor`   | Muse Spark 1.3 Contributor | minimal, low, medium, high, xhigh, max |

  Pi reads its OpenRouter key from its own login (`~/.pi/agent/auth.json`), not
  Ox's saved key: `oxd` removes `OPENROUTER_API_KEY` from its environment at
  start, and passing Ox's key to Pi would put it in the environment of every
  command Pi runs.
- **Startup check** (`CheckEfforts`). When the configuration offers `pi`, `oxd`
  runs `pi --mode rpc --no-session` once in an empty temporary directory, with
  the user's extensions, and sends `get_available_models` (which lists only
  models of providers Pi has a login for), then for each configured model
  `set_model` and `get_available_thinking_levels`, one at a time, bounded by
  `startupLimit`. Measured on this Mac: 0.24 s for 402 models and nine checks.
  It refuses a model Pi does not list and an effort level (or `off` for a model
  with none) Pi does not offer for it. `pi.Harness` takes the configured model
  IDs for this.
- **What `oxd` does with a refused Pi model** (question 6). Today a refused
  Claude model, or `claude` missing, stops `oxd` from starting
  (`read Claude's models: …`), and Ox.app shows why; with Claude in the
  built-in configuration that is right, since Claude is the default harness.
  Pi in the built-in configuration cannot follow that rule: everyone without
  `pi`, or without a ChatGPT and an OpenRouter login in Pi, would have no Ox.
  So `oxd` offers what Pi can run:
  - `pi` missing, failing to start, or timing out: every Pi model is refused
    with that reason, so Pi is not offered.
  - A model Pi does not list, or a level it does not offer for the model: that
    model is not offered.
  - No Pi model left: the `pi` harness is not offered; `harness/list` and
    `list_models` leave it out.
  - Each left-out model is logged with its reason, by `oxd` at startup.
  - A `defaults` or `titling` choice naming a left-out Pi model still refuses
    to start, with the reason: `oxd` cannot honor it. The built-in ones name
    Claude.
  - The same rule holds for a `pi` entry the user writes: one rule for every Pi
    model.
  - An existing Pi session whose model is no longer offered keeps it (Retired
    settings); its next start fails with Pi's reason, as a start does today.

  `agent.Harness` gets `Optional bool`: `oxd` offers only the models
  `CheckEfforts` accepts, and not the harness when it accepts none, instead of
  refusing to start. `pi.Harness` sets it. `checkConfig` in `cmd/oxd` collects
  the refused models of an optional harness and calls
  `(*config.Config).Withhold(harness, models)`, which removes them, removes a
  harness left with none, and re-runs the `defaults` and `titling` checks, so
  the configuration `oxd` serves is the one place that says what is offered.
  The `pi` harness stays in `newHarnesses`, so a stored Pi session still
  resolves its harness and fails at start with the reason.
- **Ask** (titling). `pi -p --mode json --no-session --no-tools --no-extensions
  --no-skills --no-prompt-templates --no-context-files --no-themes --no-approve
  --offline --system-prompt <instructions> --append-system-prompt "" --provider
  P --model M --thinking L` in an empty temporary directory, text on stdin. The
  reply is the last assistant `message_end`'s text when it stopped with `stop`,
  else its `errorMessage`, else Pi's last non-JSON line or exit.
- **Instructions.** `systemPrompt(oxSessionID, workspace)`: `agent.Style`, that
  it runs inside Ox as session `<id>` in `<dir>`, how to reach other sessions
  with the `ox` MCP server's tools, and `agent.Sessions` — Claude's text with
  "Claude Code sessions" made "agent sessions".
- **Ox.app.** `toolLabel` maps Pi's tools to Claude Code's names: `bash` →
  `Bash` (so commands render and approvals show the command), `read` → `Read`,
  `edit` → `Edit`, `write` → `Write`, `grep` → `Grep`, `find` → `Glob`, `ls` →
  `LS`; `urLabels` becomes one `harnessLabels` table. `HarnessIcon` draws Pi's
  logo (`https://pi.dev/logo-auto.svg`, the mark Pi's README uses) as a Shape
  the way `ClaudeMark` does, labeled "Pi".
- `autocheck.readOnlyTools` adds `read`, `grep`, `find`, `ls`.

### Concerns

- **Requirements.** Permission modes, Allow and Deny, Approvals wait, One answer
  per approval, Permission requests: approvals are Pi dialogs that the agent
  owns until answered, withdrawn at interrupt, idle, or exit; a second
  `Approve` finds none (`ErrApprovalNotFound`). One prompt at a time, Message
  delivery, Stop: inputs ride Pi's steer queue in order; Stop drops every
  untaken one, including those Pi queued, and each is published
  `prompt_cancelled` marked Interrupted, so its text returns and message
  senders are told. Settings shown are settings used, Pending setting changes,
  Setting changes keep the rest: Configure reports what `get_state` shows.
  Resuming the conversation, Lost conversation, Parking, Surviving restarts:
  token is the session file path. Unexpected exits, Failed turns: through
  `exited` and `result`. Sessions can start child sessions / message / read:
  through the `ox` MCP server, allowed without approval. Built-in catalog,
  Configuration checks, New-session choices, Sessions can list Ox's models:
  every client and session sees the one configuration `oxd` serves, after
  `Withhold`. Retired settings: a stored session on a withheld model keeps
  showing it. Each request still
  ends in a result or error: every wait is on Pi's response or exit, and startup
  is bounded.
- **Settings.** Model and thinking level reach Pi as flags and RPC commands and
  are read back from `get_state` at start and after every change; Pi's silent
  model substitution and thinking clamp become refusals. Permission mode never
  reaches Pi. Pi's environment variables choose no model or level.
- **Settling.** Startup waits on `get_state`, bounded by one minute. Every other
  wait (prompt, configure chain, abort) ends on Pi's response or Pi's exit,
  which ends the agent and answers every waiter. Interrupt answers its own
  open dialogs before `abort`, which otherwise never answers.
- **Process I/O.** `process.Start` reads every line, including one at EOF, and
  reports exit with the stderr tail. A stdout line that is not JSON is logged
  through `OnError`; unknown event types are ignored.
- **Construction.** The agent's phase is one value: `starting{timer}`,
  `ready`, `configuring{done, err}`, `interrupting{stops, abortSent}`,
  `exited`, so a configure `done` or interrupt waiters exist only in their
  phase. At most one `prompt` is outstanding, held in one field naming its
  command ID. Command responses route through `calls map[id]func(reply)`, owned
  by the session goroutine. Every approval rule is in `approval.go`; the
  extension only forwards.
- **Ownership.** All agent state is owned by the session goroutine. New state:
  `sent` (which inputs Pi holds, for Stop), the outstanding prompt and
  `compacting` (for ordering and compaction refusals), `running` (Pi in a run,
  for `handled`/refused prompts), approvals and judgments (Approvals), the
  session file path (Resuming), and the startup timer (Failed startup). All
  are cleared by `end`. The judgment goroutine and timer deliver through
  `Events` and are dropped once `done` closes.
- **Harness assumptions.** Every assumption above is from Pi's docs or the
  probe and goes into `docs/harnesses/pi.md`. `TestLivePi` re-checks the ones
  Ox depends on: dialog approval, steer take, clear-and-abort, resume, and lost
  resume.
- **Trust boundaries.** The extension file is written under Ox's data directory
  and only loaded by Pi. `OX_PI_MCP` carries the forwarder path, socket path,
  and session ID, the same values Claude's MCP config carries, and is removed
  from Pi's environment before any tool runs. Pi's session files stay in Pi's
  own directory, which Ox does not write.

## Check your assumptions

1. **Pi sessions use the user's own Pi setup.** Kept.
   - **Plan:** A Pi session loads everything the user's Pi loads: logins,
     settings, extensions and packages, MCP servers, skills, and `AGENTS.md`.
     Their tool calls still go through Ox's approvals; dialogs their extensions
     open are declined, since Ox has no place to show them.
   - **Alternative:** Run Pi with extensions, skills, and the user's MCP
     servers off, so a Pi session behaves only as Ox defines. The user loses
     extension-provided models and tools and their own MCP servers in Ox.
2. **What Manual asks about in Pi.** Kept.
   - **Plan:** Pi reads and searches files and uses Ox's tools without asking,
     and asks before every shell command, edit, write, and any other tool, as
     Claude does.
   - **Alternative:** Ask only before shell commands, as Ur does. Fewer
     prompts, but edits and writes happen unseen in Manual.
3. **How Pi gets into Ox.** Changed: Pi's models are listed in the
   configuration, and the built-in configuration offers Pi too (questions 5
   and 6).
4. **Requirement text** (exact wording under Requirement changes): a new Pi
   section with Pi sessions, Pi's tool approvals, and Pi's instructions; Pi
   added to Reasoning, Unexpected exits, Lost conversation, Deleting a session,
   Stopping oxd, Ox's own files, and File locations. Kept, with Configuration
   checks added for question 6.
5. **Which Pi models a new Ox offers.**
   - **Plan:** GPT-6.2 Sol through the user's ChatGPT login in Pi, and Ur's
     three models (DeepSeek V4.1 Flash, GLM 5.3 Flash, Muse Spark 1.3
     Contributor) through Pi's own OpenRouter login, each with the thinking
     levels Pi offers for it. A user sees only those their Pi is logged in for.
     Pi does not use the OpenRouter key saved in Ox's Settings.
   - **Alternative:** Feed Ox's saved OpenRouter key to Pi, so the OpenRouter
     models work without a Pi login. The key would then sit in the environment
     of every command Pi runs, which the OpenRouter API key requirement rules
     out for Ur.
6. **Pi models Pi cannot run are left out, not refused.**
   - **Plan:** At startup `oxd` offers only the configured Pi models the user's
     Pi lists, at the configured levels, and offers no Pi when `pi` is not
     installed. Ox still starts, and `oxd`'s log names each model it left out
     and why. This holds for Pi models the user adds too, so a mistyped Pi model
     just does not appear. Claude stays as it is: without `claude`, Ox does not
     start and says why.
   - **Alternative:** Refuse to start, as for Claude. Then Ox would not open
     for anyone without Pi installed and logged in to both providers, unless
     they first edit the configuration file.

## Test plan

- **Pi harness, `internal/pi/agent_test.go` (new).** The agent is built with an
  internal constructor over a buffer for stdin and no process; tests feed real
  Pi records (from the probe) through `Handle` and assert on recorded updates,
  `Snapshot`, `Idle`, and the lines written. Cases: startup `get_state` match
  and mismatch; sends held until ready, then one `prompt` at a time; steer take
  on user `message_start`, ignoring `system`; `handled` and refused prompts;
  compaction holds writing; turn updates and `result` for stop, error, and
  aborted; nested tool calls not published; Interrupt with nothing sent, with a
  prompt in flight (waits for its response), with queued steers (writes
  `clear_queue` then `abort`, drops on `abort`'s response, writes an input sent
  meanwhile); tool result dropped during abort; Configure chain, its readback,
  and a mismatch; first `message_end` reports `OnResumable(sessionFile)` once;
  resume with `messageCount: 0` reports `""` and ends with the lost-conversation
  notice. No existing test reaches this harness.
- **Pi harness, `internal/pi/approval_test.go` (new).** Routing: Ox's tools and
  read-only tools allowed in both modes; Manual asks for `bash`, `edit`, and an
  unknown tool; Auto allows `edit`, runs, asks, or judges `bash` per
  `autocheck`, with a stub decider; judgment withdrawn on interrupt; `Approve`
  writes the JSON answer and refuses a second answer; foreign dialogs answered
  `cancelled`; approvals withdrawn at `agent_settled` and exit.
- **Pi harness, `internal/pi/harness_test.go` (new).** With a stand-in `pi`
  shell script: startup check refuses an unlisted model and an unoffered level;
  Pi exiting at start ends the agent with its stderr; `Ask` returns the last
  assistant text and Pi's error.
- **Extension:** `TestLivePi` exercises `ox.js` for real; no JS unit test.
- **Config, `internal/config/config_test.go`.** `TestHarnessCommand` gets `pi`
  requiring `command`; `TestClaudeOnlySettings` gets `pi` refusing
  `thinking_summaries`; `TestLoadWritesTheDefault` reads the built-in Pi
  models. New `TestWithhold`: removes models, removes an emptied harness, and
  refuses when `defaults` or `titling` name a removed model. No existing test
  covers removing offered choices.
- **oxd, `cmd/oxd/main_test.go`.** `TestConfigOffersOnlyWhatHarnessesTake` gets
  a `pi` model with `providers` refused, and an optional harness whose
  `CheckEfforts` refuses one model (served without it) or every model (served
  without the harness), while a refused model of a harness that is not optional
  still refuses to start.
- **Pi harness, `internal/pi/harness_test.go`.** Adds: a `command` that is not
  on `PATH` refuses every model with the lookup error.
- **Ox.app, `apple/Tests/OxKitTests/ToolInputTests.swift`.** `bash` approval
  labels `Bash` and exposes its command; `read`/`edit` label `Read`/`Edit`.
- **Live, `internal/server/live_test.go` `TestLivePi` (new).** Real `pi` with
  model `opencode-go/claude-haiku-5-5`, effort `low` (needs that provider logged
  in to Pi), through the protocol: Manual approval allow creates a file and deny
  leaves it absent with the turn going on; an Ox MCP tool (`list_models`) runs
  without approval; Stop during a `sleep` with a second prompt sent drops it
  (`prompt_cancelled`) and the session returns idle with no further turn; park
  and send resumes (no lost-conversation notice) and deleting the session file
  first gives the notice and returns the prompt; titling through Pi's `Ask`.
- **Ox.app look:** a screenshot of the session list and a Pi approval, for the
  icon and the `Bash` approval card.

## Implementation plan

1. `internal/pi/ox.js` and `internal/pi/extension.go`: the extension, embedded,
   and `WriteExtension(path)` (write by rename). `internal/paths/paths.go`:
   `Pi()`.
2. `internal/pi/messages.go`: parse a stdout line into a typed record
   (`response`, session events used above, `extension_ui_request`), with
   non-JSON lines as their own event.
3. `internal/pi/agent.go`: launch, phases, `Send`, take, turn updates,
   `Interrupt`, `Configure`, resumable token, lost conversation, `Stop`, `end`,
   startup timer, `systemPrompt`.
4. `internal/pi/approval.go`: routing, judge, `Approve`, foreign dialogs,
   withdrawal.
5. `internal/pi/harness.go`: `Harness(command, extension string, models
   []string, decider autocheck.Decider)` with the startup check
   (`sync.OnceValues`) as `CheckEfforts`, `Start`, and `Ask`.
6. `internal/config/config.go`: `pi` takes and requires `command`;
   `(*Config).Withhold`. `internal/config/default.json`: the `pi` harness and
   its four models. `internal/autocheck/model.go`: Pi's read-only tools.
   `internal/agent/agent.go`: `Harness.Optional`.
7. `cmd/oxd/main.go`: `-pi` flag defaulting to `paths.Pi`, made absolute;
   write the extension when the configuration offers `pi`; register `"pi"` in
   `newHarnesses`; `checkConfig` withholds an optional harness's refused models
   and logs each.
8. Tests above (Go), then `TestLivePi`.
9. Ox.app: `Wire.swift` labels table; `HarnessIcon.swift` Pi mark; Swift test.
10. Documentation and requirements below.

## Requirement changes

- **Added** (new section `## Pi`, after `## Ur`):
  - **Pi sessions.** A Pi session runs the user's own Pi, with the providers,
    logins, extensions, MCP servers, and settings the user set up for it, on the
    model and thinking level Ox.app shows; Ox refuses a model or level Pi does
    not offer rather than let Pi choose another. Pi works in the session's
    directory, parks and resumes its conversation like a Claude session, and a
    failed start shows why, in Pi's own words, and returns the prompt to the
    composer.
  - **Pi's tool approvals.** In Manual, Pi reads and searches files and uses
    Ox's own tools without asking, and asks before every other tool call. In
    Auto, Pi's shell commands follow the rules Permission modes gives, and its
    other calls run without asking. A denied call tells Pi why and the turn goes
    on. Dialogs the user's own Pi extensions open are declined.
  - **Pi's instructions.** Pi knows that it is an Ox session, which one, and how
    to reach the other sessions, and follows Ox's style, along with the
    instruction files Pi itself loads.
- **Changed:**
  - **Reasoning.** Old: "When Ur reasons, or Claude reasons with thinking
    summaries turned on in the configuration, the transcript shows the
    reasoning, …" New: "When Ur or Pi reasons, or Claude reasons with thinking
    summaries turned on in the configuration, the transcript shows the
    reasoning, …" (rest unchanged).
  - **Unexpected exits.** Old: "A Claude or Ur process that exits …" New: "A
    Claude, Ur, or Pi process that exits …" (rest unchanged).
  - **Lost conversation.** Old: "whether Claude's or Ur's saved one" New:
    "whether Claude's, Ur's, or Pi's saved one".
  - **Deleting a session.** Old: "leaves Claude's transcript, Ur's saved
    conversation, the session's branch, and the workspace on disk" New: "leaves
    Claude's transcript, Ur's and Pi's saved conversations, the session's
    branch, and the workspace on disk".
  - **Stopping oxd.** Old: "Stopping `oxd` stops every Claude process and Ur
    command it runs" New: "Stopping `oxd` stops every Claude and Pi process and
    Ur command it runs".
  - **Ox's own files.** Old: "…Ur's saved conversations, Claude's `ox` plugin,
    and the log…" New: "…Ur's saved conversations, Claude's `ox` plugin, Pi's
    `ox` extension, and the log…".
  - **File locations.** Old: "…session worktrees, and Claude's `ox` plugin in
    the user's XDG directories…" New: "…session worktrees, Claude's `ox` plugin,
    and Pi's `ox` extension in the user's XDG directories…".
  - **Configuration checks.** Old: "`oxd` refuses to start with a
    configuration that is malformed or that it cannot honor, and says why."
    New: "`oxd` refuses to start with a configuration that is malformed or that
    it cannot honor, and says why. A configured Pi model that the user's Pi
    cannot run, at a level it offers, is left out instead, and so is Pi when it
    is not installed; `oxd` starts and its log says what it left out."

## Documentation updates

- `docs/harnesses/pi.md` (new): Pi's observed RPC behavior, from the probe
  findings above and `TestLivePi`. `AGENTS.md`'s Documentation list and Source
  Map add it and `internal/pi`.
- `docs/configuration.md`: the built-in catalog now holds Pi; the `pi` harness,
  its `command`, model IDs, effort levels, empty efforts meaning `off`; and the
  startup check, which leaves out Pi models Pi cannot run instead of refusing.
- `docs/architecture.md`: a "The Pi agent" section (process, phases, approvals
  in `oxd`, the extension) and the `internal/pi` row in the package table.
- `docs/protocol.md`: `pi` as a harness name; Pi's approval request example and
  what Pi reads from `session/approve`; Pi's interrupt.
- `README.md`: Pi as an optional requirement, the Pi extension row in the Files
  table, and `make live` covering Pi.
