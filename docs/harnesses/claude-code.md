---
covers: >-
  Claude Code's CLI as observed: its flags, its stream-json protocol, and its
  behavior, each with the version it was observed in.
does_not_belong:
  - >-
    Advice to the program driving Claude Code.
  - >-
    Behavior that was not observed.
  - >-
    Behavior stated without the version it was observed in.
---

# Claude Code: `claude -p` with stream-json

The Claude Code 2.1.348 probes ran on macOS 27.2.1 (arm64) with a Claude subscription and Haiku 5.5 at low
effort. Each probe of pending permissions, parallel calls and MCP timeouts
ran `claude -p` from a fresh project with its own temporary home and
`CLAUDE_CONFIG_DIR`. The host exchanged stream-json over pipes and recorded
both sides of each local stdio MCP exchange.

The Claude Code 2.1.351 probes ran on the same machine against a
[loopback provider](#loopback-provider), each from a fresh project with its own
temporary `HOME` and `CLAUDE_CONFIG_DIR`, except one run with the user's own
login and settings. The provider scripted every answer, so these runs show the
order of records, not model behavior.

The 2.1.354 probes used the same loopback setup with an MCP server whose one
tool answered only when told to. The 2.1.355 turn, interrupt and settings probes
also used a scripted provider. A probe establishes that an order can occur, not
that other orders are impossible.

Unless otherwise marked, observations come from 2.1.312 through 2.1.345
(October–December 2026).

## Launch

One process serves a conversation across turns while its stdin stays open.
Closing stdin lets Claude exit on its own once no foreground tool runs; while
one runs, Claude keeps running (2.1.331). `claude -p` with empty stdin exits 1.

Each Bash tool call, foreground or background, runs in its own session
(`setsid`), outside Claude's process group. SIGTERM to Claude alone ends them
with Claude, which exits within about a second (2.1.331).

SIGINT can exit 0 with empty stdout; SIGTERM exits 143.

### Flags

Launch forms observed:

```
claude -p \
  --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages \
  [--thinking-display summarized] \
  --replay-user-messages \
  --permission-mode <mode> --permission-prompt-tool stdio \
  --system-prompt-snapshot off \
  --model <model> --effort <level> \
  [--append-system-prompt <text>] \
  [--allowedTools=mcp__<server>__<tool>,...] \
  [--disallowedTools=<tool>,...] \
  [--settings <json>] \
  [--mcp-config '{"mcpServers":{...}}'] \
  (--session-id <uuid> | --resume <uuid> | --resume <parent> --fork-session --session-id <uuid>)
```

- `--verbose` is required with `--output-format stream-json`.
- `--include-partial-messages` adds `stream_event` lines carrying raw Anthropic
  SSE events (text and thinking deltas).
- `--thinking-display summarized` streams Claude's summary of its thinking in
  `thinking_delta`. It is accepted though absent from `--help` (2.1.330).
- `--replay-user-messages` echoes each prompt back as a `user` line with
  `isReplay: true` and the prompt's `uuid` once Claude takes it into a turn.
- `--permission-prompt-tool stdio` routes permission prompts to the host as
  `can_use_tool` control requests on stdout. The alternative is
  `--permission-prompt-tool mcp__server__tool`.
- `--system-prompt-snapshot`: by default Claude records the fully composed
  system prompt on the first request and reuses it, including across `--resume`,
  until compaction, so a later launch's `--append-system-prompt` has no effect.
  With `off`, it takes effect, on a resumed conversation too (2.1.356).
- `--allowedTools` and `--disallowedTools` are variadic and consume every
  following argument that is not a flag.
- `-p` skips the trust dialog and silently drops invalid non-managed settings.
- Settings files reload while running; model and effort changes need control
  requests.
- `--help` omits some documented flags, including `--permission-prompt-tool`,
  `--max-turns`, and `--system-prompt-file`.

**Cross-session messages (2.1.328).**

- Every process, `-p` included, listens on `/tmp/cc-socks/<pid>.sock`
  (`$XDG_RUNTIME_DIR/cc-socks/` when that is set) for cross-session messages
  from the user's other local Claude Code sessions. The model gets `ListAgents`
  and `SendMessage`, which list and message those sessions. Other sessions list
  a `-p` process as `interactive`, named after its working directory (2.1.328).
- `--disallowedTools=SendMessage,ListAgents` removes both tools from the main
  thread and its subagents; the socket stays bound (2.1.328).
- The `crossSessionInbound` setting takes `accept`, `hold`, or `refuse`. Unset,
  a message is delivered only when the sender's permission-mode class matches
  the receiver's. `--settings '{"crossSessionInbound":"refuse"}'` outranks
  `accept` in project settings, and managed settings can only make it stricter.
  With `refuse`, the process stays listed and the sender's `SendMessage`
  succeeds. The sender then gets a `[Cross-session delivery notice]` that the
  message was refused, and the receiving process writes nothing and starts no
  turn (2.1.328).

An accepted message starts a turn in an idle process:

1. `command_lifecycle started` with the `uuid` of an `isMeta` user entry as
   `command_uuid`.
2. `system init`, the reply and `result`.
3. `command_lifecycle completed`.

Without `--replay-user-messages`, stdout carried no `user` line with the
message. The transcript held it as `<cross-session-message from="uds:<socket>"
from-name="<name>" from-mode="prompting">…</cross-session-message>`, with
`origin.kind` `"peer"`.

**Tool and permission flags.**

- The `init` line lists the subagent tool as `Task`. `--disallowedTools=Agent`
  or `=Task`, or a bare `Agent` in `permissions.deny`, removes it from the
  model's tool list. Skills with `context: fork` still run in their subagent
  (2.1.330).
- `--disallowedTools=EnterWorktree,ExitWorktree` drops both tools from the
  `init` line's tool list (2.1.331).
- `auto` runs an MCP tool `--allowedTools` names, read-only or not, without
  asking and without a classifier refusal (2.1.328).
- `--permission-mode=manual` holds over a `permissions.defaultMode` in the
  user's settings, including `"auto"` (2.1.332).
- `--disallowedTools=EnterPlanMode,ExitPlanMode` drops both tools from the
  `init` line's tool list, and `ToolSearch` cannot load them. A `/plan` prompt
  then changes no mode (2.1.332).

**Tool catalog (2.1.351).** Without `--tools`, the `init` line listed `Task`,
`AskUserQuestion`, `Bash`, `CronCreate`, `CronDelete`, `CronList`, `Edit`,
`EnterPlanMode`, `EnterWorktree`, `ExitPlanMode`, `ExitWorktree`, `ListAgents`,
`Monitor`, `NotebookEdit`, `PushNotification`, `Read`, `ReportFindings`,
`ScheduleWakeup`, `SendMessage`, `Skill`, `TaskStop`, `ToolSearch`, `WebFetch`,
`WebSearch`, `Workflow` and `Write`, with no `Glob` or `Grep`. The first API
request carried only `Agent`, `AskUserQuestion`, `Bash`,
`DeferredToolPlaceholder`, `Edit`, `ListAgents`, `Read`, `ReportFindings`,
`ScheduleWakeup`, `Skill`, `ToolSearch`, `Workflow` and `Write`. Its system
prompt named the rest as deferred tools for `ToolSearch` to load.

With `--tools Bash,Read,Edit,Write,Glob,Grep --strict-mcp-config`:

- The `init` line listed exactly `Bash`, `Edit`, `Glob`, `Grep`, `Read` and
  `Write`, and `mcp_servers` was empty.
- The API request carried those six and `DeferredToolPlaceholder`.
- With `--tools=` and one `alwaysLoad` MCP server, the request carried that
  server's tools and `DeferredToolPlaceholder`. With `ENABLE_TOOL_SEARCH` set to
  `false` in the `env` of `--settings`, it carried only the server's tools
  (2.1.356).
- `init` still listed skills from Claude Code's built-in plugins, though it
  offered no `Skill` tool.

### Environment

- `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` enables
  [`session_state_changed`](#startup) events.
- `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING=0` makes Claude report `idle` at the end
  of a turn while background tasks keep running, then `running` when a turn they
  trigger begins. With the default, a background subagent keeps the state at
  `running` until it finishes, and the follow-up turn gets no fresh `running`.
  Background Bash and Monitor report `idle` either way.
- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` removes `run_in_background` from
  the Bash schema sent to the API. A Bash call that still passed
  `run_in_background: true` did not run; its `tool_result` was an error,
  ``<tool_use_error>InputValidationError: Bash failed due to the following
  issue:\nAn unexpected parameter `run_in_background` was provided</tool_use_error>``,
  and no `background_tasks_changed` or `task_started` followed (2.1.351).
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`: see
  [Loopback provider](#loopback-provider) (2.1.351).
- Claude reads inherited variables that override flags and subscription login:
  - In `-p` mode an inherited `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is
    always used instead of the subscription.
    `CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR` and `ANTHROPIC_UNIX_SOCKET` are other
    credential sources.
  - `CLAUDE_CODE_EFFORT_LEVEL` overrides `--effort` and the
    `apply_flag_settings` effort (2.1.331: with `CLAUDE_CODE_EFFORT_LEVEL=low`
    and `--effort=high`, Bash's `CLAUDE_EFFORT` read `low`).
  - `CLAUDE_CODE_OAUTH_TOKEN` supplies a subscription login.
- A user, project, or local settings file's `env` block and `apiKeyHelper` set
  the same overrides. `--settings` outranks them; in it, `"apiKeyHelper": ""`
  and an `env` block mapping a variable to `""` unset each one. An `env` block
  names variables one by one and cannot blank a prefix (2.1.332, observed).
  A `--settings` `env` block also sets `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS`
  and `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` for the process (2.1.351).
- `CLAUDE_CONFIG_DIR` (default `~/.claude`) isolates settings, history, plugins
  and login. With it set, Claude keeps trust, account and MCP state in
  `$CLAUDE_CONFIG_DIR/.claude.json` and leaves `~/.claude.json` alone, and its
  Keychain login is a separate `Claude Code-credentials-<hash>` item. A fresh
  directory starts logged out; `claude auth login` with the variable set logs
  it in (2.1.351).
- Claude sets `CLAUDE_CODE_SESSION_ID` in its tools' environment, so the agent
  can read its own conversation ID.
- Retry and timeout knobs: `API_TIMEOUT_MS` (default 600000),
  `CLAUDE_CODE_MAX_RETRIES` (default 10, max 15),
  `CLAUDE_ENABLE_STREAM_WATCHDOG=0`.

## Wire protocol

Stdin and stdout carry one JSON object per line, terminated by `\n`. The last
line can end at EOF. Base64 images and large tool results produce long lines.
`stream_event` lines carry an SSE event in `.event`. On
[failure](#errors-and-exit), stdout can carry plain text. Stderr carries
invalid-option errors and warnings about an unknown effort level.

In the seven 2.1.348 runs, the longest recorded stdout line was the `initialize`
response: 21,517 bytes after redacting `account` and re-encoding as compact
ASCII JSON, excluding the newline. Stderr was empty.

Control envelope: `{"type":"control_request","request_id":"<unique>","request":{...}}`.
Each response carries its request's `request_id`; unrelated `control_response`
lines arrive interleaved. The table shows request and response fragments.

| Request                                                                              | Effect                                                                                                                                         |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"subtype":"initialize"}`                                                           | Handshake; commands and models.                                                                                                                |
| `{"subtype":"get_settings"}`                                                         | Reported settings, not necessarily the [current turn's effort](#models-and-effort). Answered without `initialize`.                             |
| `{"subtype":"mcp_status"}`                                                           | Server status and tools before the first prompt (2.1.353–2.1.354). See [MCP servers](#mcp-servers).                                             |
| `{"subtype":"get_context_usage"}`                                                    | Context window use.                                                                                                                            |
| `{"subtype":"interrupt"}`                                                            | Stops the running turn and its tools. Response: `{"still_queued":[...]}`.                                                                      |
| `{"subtype":"interrupt","cancel_queued":true}`                                       | Also drops prompts Claude has not taken yet.                                                                                                   |
| `{"subtype":"set_model","model":"haiku"}`                                            | Changes the model. Does not change effort.                                                                                                     |
| `{"subtype":"set_permission_mode","mode":"acceptEdits"}`                             | Changes the permission mode. Response: `{"mode":<mode>}`, with `default` for `manual`.                                                         |
| `{"subtype":"apply_flag_settings","settings":{"model":"haiku","effortLevel":"max"}}` | In-process flag override (no settings file write). See [Models and effort](#models-and-effort). `"effortLevel":null` clears effort.             |
| `{"subtype":"reload_skills"}`                                                        | Rescans skills; response `{"skills":[...]}`. Skills added after `initialize` are neither listed nor invocable until this runs.                 |
| `{"subtype":"reload_plugins"}`                                                       | Response has a refreshed `commands` list in the `initialize` shape.                                                                            |

Response examples:

```json
{"type":"control_response","response":{"subtype":"success","request_id":"..."}}
{"type":"control_response","response":{"subtype":"error","request_id":"...","error":"bad model"}}
```

Claude waits for a `control_response` to its requests. An error response has
this shape:

```json
{"type":"control_response","response":{"subtype":"error","request_id":"<id>","error":"Unsupported control request"}}
```

`{"type":"control_cancel_request","request_id":"..."}` withdraws a pending
`can_use_tool`.

`get_model`, `get_state`, `get_session_state` and `status` are unsupported
(2.1.351).

### Records

- [`system`](#startup): initialization, status, tasks and session state.
- [`user`](#prompts): prompt echoes and [tool results](#tool-calls).
- [`stream_event` and `assistant`](#output): deltas and complete blocks.
- [`tool_progress`](#mcp-servers): heartbeats during long MCP calls (2.1.348).
- [`control_request` and `control_response`](#wire-protocol): commands and
  replies, including [permission requests](#permissions).
- [`control_cancel_request`](#interrupt): withdrawal of a pending request.
- [`command_lifecycle` and `result`](#end-of-work): prompt state and turn result.
- [`rate_limit_event`](#usage-and-limits): subscription windows.
- [`conversation_reset`](#conversations): `/clear`.

## Startup

The `initialize` control request:

```json
{"type":"control_request","request_id":"initialize","request":{"subtype":"initialize"}}
```

The response carries the slash-command catalog and the model list. No model turn
runs and no conversation is created. In seven fresh processes (2.1.348), the
response was the first stdout line, 387–444 ms after the host sent the request.
It included a `capabilities` list with entries such as `ui_surface_v1` and
`mcp_call_result_not_for_model_v1`.

Response fragment:

```json
{"type":"control_response","response":{"subtype":"success","request_id":"initialize","response":{
  "commands":[{"name":"probe:probe-skill","description":"(probe) Review","argumentHint":"file","aliases":["probe-skill"]},
              {"name":"clear","description":"Clear","argumentHint":"","builtin":true}],
  "models":[{"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)",
             "supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"]},
            {"value":"haiku","resolvedModel":"claude-haiku-5-5","displayName":"Haiku", "...":"..."}]}}}
```

- A refusal is `{"subtype":"error","request_id":"initialize","error":"..."}`.
- The response carries `session_state` (`idle` or `running`). Sent during a
  turn, `initialize` is answered at once with `running` (2.1.331).
- `initialize` waits for SessionStart hooks to finish but not for MCP servers
  to connect. The first turn waits for the servers (2.1.331).
- `claude -p --safe-mode --input-format stream-json --output-format stream-json
  --verbose`, with no `--model` and no MCP config, answered `initialize` and
  exited 0 about a second after stdin closed. With `--safe-mode`, Claude lists
  the same models and runs no hooks (2.1.332).

`initialize` lists models but not the one in use. `get_settings`, sent as the
first line with no `initialize`, is answered at once, before any turn (2.1.351):

```json
{"type":"control_response","response":{"subtype":"success","request_id":"1","response":{
  "effective":{"...":"..."},"sources":[...],"served_settings_state":{...},
  "applied":{"model":"claude-opus-5-5","effort":"medium","apiProvider":"firstParty","...":"..."}}}}
```

`applied.model` is the resolved model ID; with `ANTHROPIC_MODEL=fixture` it was
`fixture`. `apiProvider` is `firstParty` for the Anthropic API.

**`system` records.**

- `init`: `session_id`, `model` (resolved ID), `tools`, `mcp_servers`,
  `slash_commands`, `skills`, `permissionMode` (the mode the turn runs in, with
  `manual` reported as `default`). Emitted at the start of every turn, including
  turns Claude starts itself. [`initialize`](#startup) supplies startup
  data. Each `mcp_servers` entry is `{name, status, source}`, with `status`
  `connected`, `failed`, or `needs-auth`; a server whose command is missing or
  whose `initialize` fails is `failed`, and Claude runs without its tools.
- `status`: `status` and `permissionMode`, emitted after every permission mode
  change, such as a `set_permission_mode` (after its `control_response`).
  In 2.1.351 a `status` record with `"status":"requesting"`,
  `user_message_uuids` and `written_at` also preceded every model request:
  after `system init` at the start of a turn, and after each tool result.
- `permission_denied`: `tool_name`, `tool_use_id`, `decision_reason_type` and
  `message`, emitted in `dontAsk` mode before the denied call's error
  `tool_result` (2.1.351).
- `session_state_changed`: `state` is `running`, `requires_action` (just before
  a `can_use_tool` request) or `idle`. Earlier records carried
  `"sdk_host_only":true`; the 2.1.348 permission probes omitted that field.
  In 2.1.351, `running` preceded `system init` and `idle` followed `result`
  in the probes. See [End of work](#end-of-work) for the SDK's ordering caveat.
- `commands_changed`: `commands` replaces the slash-command catalog (possibly
  with an empty list).
- `task_started`: `task_id`, `tool_use_id`, `is_backgrounded`. Foreground tasks
  get this too but never join the live set.
- `task_updated`: task progress.
- `task_notification`: `task_id`, `tool_use_id`, `status` (`completed` /
  `stopped` / `failed`), `summary`.
- `background_tasks_changed`: `tasks[]` is the complete live set, each item
  carrying `task_id`. Not emitted at startup.
- `turn_preempted` (`preempted_by_uuid`) is sent only when `initialize` declares
  `rapidFollowupPreempt`. Without that declaration a running turn is never
  preempted by a new prompt.

## Conversations

`--session-id <uuid>` sets a new conversation's ID. `--resume <uuid>` continues
it; `--resume <parent> --fork-session --session-id <uuid>` forks it under a
new ID. `--session-id` requires a UUID.

A resumed process uses its own flags, not the previous process's `--mcp-config`,
`--settings`, `--plugin-dir`, `--add-dir`, `--fallback-model`,
`--append-system-prompt`, model, effort or permission mode (2.1.327). Both
`system init`'s `permissionMode` and approval requests followed the new
`--permission-mode` (`default` without one), whatever mode the transcript was
written in. For 2.1.355 without `--model`, see [Models and effort](#models-and-effort).

After an interrupted MCP call and `idle`, SIGTERM ended Claude in about 5 ms.
A new process with `--resume` sent its first model request about 90 ms after
launch, carrying the interrupted prompt and call (2.1.354, 5 of 5). With a new
process for each of 15 finished turns, ended by closing stdin or by SIGTERM,
each exited within 17 ms and every request carried all the earlier answers.

In 2.1.355 on a Mac, a fresh process was ready in 90 ms with an empty history,
95–110 ms with 5 MB sent per request and 117 ms with 2,400 tool calls. The
longest gap between turns was 120 ms. Each new request began with the previous
request's content, including thinking. The probe did not measure cache hits.
In a separate probe, the last answer was already on disk at the end of all
1,459 uninterrupted turns checked.

A new process can `--resume` a conversation at once after the process running it
receives SIGTERM, while that process is still exiting; the resumed conversation
keeps the earlier turns (2.1.329).

`--resume` finds a conversation by its ID from a working directory other than
the one it started in, even after that directory is deleted, and the resumed
conversation keeps the earlier turns (2.1.336, Haiku).

`--resume` needs a saved transcript. `command_lifecycle started` and
`system/init` come before the first user entry is written; `system/init` can
already have a transcript file with only metadata. In a new Haiku conversation
on 2.1.328, the prompt was on disk by the first model stream event, before an
approval and before any `result`. A fork also needs its first saved turn.

Reusing a conversation ID (2.1.351):

| First process | Then | Result |
| --- | --- | --- |
| `--session-id X`, `initialize`, SIGTERM before any prompt | — | No transcript file under `projects/`. |
| Same | `--resume X` | Error `result` `No conversation found with session ID: X`, exit 1. |
| Same | `--session-id X` | Started normally and answered a prompt. |
| `--session-id X`, one finished turn, SIGTERM | `--session-id X` | Empty stdout; stderr `Error: Session ID X is already in use.`; exit 1. |
| Same | `--resume X` | The next request carried the earlier prompt and answer. |
| `--session-id X`, prompt taken (`command_lifecycle started`, `status requesting`), SIGTERM while the API request had no response | — | The transcript file existed and held the prompt. |
| Same | `--resume X` | The next request carried the first prompt, a synthetic assistant `No response requested.` and the new prompt. |
| `--session-id X`, SIGTERM after two text deltas | `--resume X` | Same as the row above: the partial answer was not kept. |
| `--session-id X`, SIGTERM at `command_lifecycle started`, API request held | `--resume X` | 3 of 3: the transcript lacked the prompt and `--resume` failed. |
| `--session-id X`, SIGTERM at `system init`, API request held | `--resume X` | 3 of 3: the transcript held the prompt and `--resume` worked. |
| `--session-id X`, SIGTERM at the first `status requesting`, API request held | `--resume X` | 3 of 3: the transcript held the prompt and `--resume` worked. |

`/clear` emits `conversation_reset` under the old `session_id`. The following
`system/init` and empty successful `result` carry the new `session_id`, whose
transcript has user entries by that result (2.1.328). `--resume` can continue
that new conversation. The `new_conversation_id` in the reset event is not the
new `session_id`.

### Storage

- Path: `$CLAUDE_CONFIG_DIR/projects/<encoded-cwd>/<uuid>.jsonl`.
- Subagents: `<uuid>/subagents/agent-<id>.jsonl` beside `agent-<id>.meta.json`
  holding `{"toolUseId": ...}`. In the main file, subagent entries have
  `isSidechain: true`.
- Entries carry ISO `timestamp` (the first few may lack one), `cwd`, `uuid`, and
  `entrypoint` on an early entry: `cli` (terminal), `claude-desktop`, or
  `sdk-cli` (`claude -p` and the Agent SDK). `sdk-cli` transcripts also carry
  `promptSource:"sdk"`.
- The entry `uuid` of a user message is the prompt's `uuid`. Tool calls without
  a result belong to interrupted turns.
- Titles: `{"type":"custom-title","customTitle":...}` from `/rename` and
  `{"type":"ai-title","aiTitle":...}`, repeated through the file; the last of
  each wins, custom over generated.
- Images of prompts: a copy of each in
  `/private/tmp/claude-<uid>/<encoded-cwd>/<uuid>/images/<n>.png`, readable only
  by the user, wherever `CLAUDE_CONFIG_DIR` and `TMPDIR` point. It stays after
  Claude exits (2.1.356).
- Slash commands appear in transcripts and replayed prompts as
  `<command-message>…</command-message><command-name>/…</command-name><command-args>…</command-args>`,
  without the rendered skill body.
- Transcripts are deleted after `cleanupPeriodDays` (default 30); after that the
  conversation cannot be resumed.

## Models and effort

- `models[].value` is the identifier accepted by `--model` and runtime model
  changes. `resolvedModel` is the model an alias selects.
  `supportedEffortLevels` lists the effort choices for models with
  `supportsEffort`.
- Logged in, `models` lists the aliases and full model IDs. Among them,
  `claude-haiku-4-5-20251001` has no `supportsEffort`, and `claude-opus-4-6` and
  `claude-sonnet-4-6` take only `low`, `medium`, `high`, and `max`. Logged out,
  `initialize` still succeeds and lists only the aliases, each with its
  `resolvedModel`; a built-in ID such as `claude-opus-5-5` appears only as an
  alias's `resolvedModel` (2.1.332).
- Given `--effort` with a model that takes no effort, such as Haiku 4.5, Claude
  runs without effort and reports none.
- In the earlier probes Claude accepted an unknown model in `--model` or a
  runtime change and failed only on the next prompt. An unknown `--effort`
  produced a stderr warning and Claude ran at its default effort. See below
  for `set_model` validation in 2.1.355.
- Without `--model` (2.1.351), the `initialize` response listed `default`,
  `opus`, `fable`, `sonnet` and `haiku`, with `default` resolving to
  `claude-opus-5-5`. With an API key and no settings, `system init`, the API
  request and `assistant` lines all named `claude-opus-5-5`. With the user's
  subscription login and `"model": "opus"` in their settings, `system init`
  and `result.modelUsage` named `claude-opus-5-5`.

The [control requests](#wire-protocol) `set_model` and `apply_flag_settings`
change the model at runtime. Only the latter also sets effort.

2.1.351, logged out with an API key against a loopback provider:

- With `--safe-mode`, `initialize` named the models `Default (recommended)`,
  `Opus`, `Fable`, `Sonnet` and `Haiku` in `displayName`. `default` and `opus`
  resolved to `claude-opus-5-5`, `fable` to `claude-fable-5-2`, `sonnet` to
  `claude-sonnet-5-5` and `haiku` to `claude-haiku-5-5`. Each had
  `supportsEffort` and the levels `low`, `medium`, `high`, `xhigh` and `max`.
- In a session process that had not sent `initialize`, `get_settings` reported
  `applied.model` `claude-opus-5-5` at `medium`. `apply_flag_settings` with
  `claude-haiku-5-5` at `high` succeeded; `get_settings` then reported both,
  and the next API request carried `model` and `output_config.effort`.
- `apply_flag_settings` with model `bogus-model` succeeded and `applied.model`
  became `bogus-model`. An unknown `effortLevel` succeeded and left the effort
  unchanged. Model `sonnet` was reported as `claude-sonnet-5-5`.
  `"effortLevel":null` returned the effort to `medium`. `set_model` replied with
  `response.model`.
- Once the conversation had a turn, each `apply_flag_settings` that changed the
  model was followed by a `user` record with `isReplay: true`,
  `local_command_run` and the content
  `` <local-command-stdout>Set model to `claude-sonnet-5-5`</local-command-stdout> ``,
  before the success reply, whether idle or mid-turn. Before the first turn
  there was none.
- Applied while a turn waited on a tool result, `claude-opus-5-5` at `max` took
  the turn's next request to `claude-opus-5-5` at the earlier effort `low`. The
  next turn ran at `max`.
- Launched with `--model=claude-haiku-5-5 --effort=xhigh`, `get_settings`
  reported both. With `--model` alone, the effort was `medium`.

2.1.355, logged out with an API key against a loopback provider:

- One process answered `initialize`, then `get_settings`, within 75 ms of
  launch. `default` and `opus` resolved to `claude-opus-5-6`, and `sonnet` to
  `claude-sonnet-5-6`.
- A conversation begun with `--model=claude-sonnet-5-5 --effort=low` and resumed
  with neither flag reported the same model at `medium`. Resumed with
  `--model=claude-haiku-5-5 --effort=xhigh`, `get_settings` reported both and
  the next turn ran on that model.
- `claude-haiku-4-5-20251001` with `--effort=high` reported `effort: null`.
  `bogus` with `--effort=bogus` reported model `bogus` at `high`.
- `set_model` sent the provider a request of its own to validate the model, and
  failed if that did. `apply_flag_settings` sent none.
- **The requested effort took effect the next turn.** While a turn that began on
  `claude-opus-5-6` at `low` waited on a tool, `apply_flag_settings` with
  `claude-sonnet-5-6` at `max` made `get_settings` report both, but the turn's
  next request carried `claude-sonnet-5-6` at `low`. The next turn ran at `max`.
- Between turns, after the host awaited `apply_flag_settings` with `model` and
  `effortLevel`, the next request carried both in 120 of 120 trials.
- With only `model` in `apply_flag_settings` during a turn, `get_settings`
  reported what the turn's next request carried:

  | Turn began on | Changed to | Next request |
  | --- | --- | --- |
  | `claude-opus-5-6` at `low` | `claude-sonnet-5-6` | At `low` |
  | `claude-opus-5-6` at `xhigh` | `claude-opus-4-6` | At `high` |
  | `claude-opus-5-6` at `xhigh` | `claude-haiku-4-5-20251001` | No effort |
  | `claude-haiku-4-5-20251001` | `claude-opus-5-6` | At `medium` |

## Prompts

`user` record fragment:

```json
{"type":"user","uuid":"<your id>","session_id":"","message":{"role":"user","content":[...]},"parent_tool_use_id":null,"priority":"next"}
```

- `content` may be a string or content blocks:
  - `{"type":"text","text":"..."}`
  - `{"type":"image","source":{"type":"base64","media_type":"image/png","data":"..."}}`
    (PNG, JPEG, GIF, WebP). A prompt of image blocks, with or without a text
    block, is taken as a text prompt is: `command_lifecycle` reports it the same
    way, and its replay echo carries the image blocks. Claude normalizes the
    images itself: a 6.75 MB PNG, a 9000×100 PNG, and JPEG data labeled
    `image/png` all succeed, and later turns and `--resume` still work
    (2.1.331).
  - `{"type":"document","source":{"type":"base64","media_type":"application/pdf","data":"..."}}`
- Claude reports the prompt's `uuid` back when it takes the prompt into a turn
  (see [End of work](#end-of-work)).
- A `user` line whose `content` is a plain string, or one with `isReplay: true`,
  is the prompt echo.
- A message cannot be withdrawn once written, short of an interrupt with
  `cancel_queued`.
- Slash commands and user-invocable skills are plain prompt text: `/review
  src/main.rs`. Local commands such as `/model` and `/clear` complete without a
  model call. `/model sonnet` and `/effort high` change the process's settings
  with confirmation in reply text, not a structured settings acknowledgment
  (2.1.328). An unknown command reaches the model as ordinary text.
  In earlier probes `--disable-slash-commands` disabled commands and skills;
  streamed `client_composed: true` bypassed slash dispatch.
- In 2.1.355 with `--disable-slash-commands`, `/model now`, `/settings now` and
  `/clear` still ran as local commands: no model request, no text, and a
  successful `result`. With `client_composed: true` on the `user` line they
  reached the model as text. That field also moved a prompt sent during a tool
  call: its text, `The user sent a new message while you were working: ...`,
  came in a `system` message after the `tool_result`, not as a block beside it.
- With a space before them, `/model now`, `/settings now` and `/clear` reached
  the model as text (2.1.356, `--disable-slash-commands`).
- With `isSynthetic: true` on the `user` line, the text came to the model after
  `[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]` and a newline, and without
  `The user sent a new message` (2.1.355, 3 runs). During a tool call it came in
  a `system` message, and as the first prompt in a `user` message. A steer sent
  beside it kept its own wrapper. `command_lifecycle` reported both the same way.
  `isMeta: true` and `origin: {"kind":"peer"}` left the user's wrapper.

An idle process reports `session_state_changed running` within milliseconds of
receiving a prompt, before taking it (2.1.328). Either
[`command_lifecycle started`](#end-of-work) or the [prompt echo](#flags) shows
that Claude took the prompt. Output and completion arrive separately.

The default `priority` depends on Claude's feature flags (2.1.326). With
`"priority":"next"`, a prompt sent during a turn joins it at the next
opportunity (steering) or runs as its own turn (2.1.328):

| When the prompt arrives | Order |
| --- | --- |
| A tool is running | `tool_result`, then `command_lifecycle started` for the new prompt. No new `system init`; the turn ends with one `result`. |
| `can_use_tool` is pending | The prompt waits for the answer, then for its `tool_result`, before Claude takes it. |
| No more tools run | The turn's `result`, then `started`, a new `system init` and a separate `result` for the new prompt. `idle` follows only the last turn. |

In 2.1.351, two `priority: "next"` prompts sent during a tool call both
reported `command_lifecycle started` before the next assistant output. When
no more tools ran, three waiting prompts started together after the current
`result` and received one response. Of four prompts sent to an idle process,
the first started alone.

**Writing a steer did not establish that Claude had queued it (2.1.355).**
With an MCP call held, `queued` followed the write by 1–2 ms. When the tool
server answered after `queued`, the prompt `started` before the next model
request. Without that wait, in 1 of 120 runs under load, Claude reported
`queued` for two earlier writes 8 ms after the `tool_result`. Both missed the
next request. They `started` together after the `result` and reached the model
as one `user` text block, joined by a newline and without a wrapper.

## Output

**`stream_event` fragment.**

```json
{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"The command"}},
 "session_id":"...","parent_tool_use_id":null,"api_message_id":"msg_..."}
```

- Text and thinking arrive as `content_block_delta` with `delta.type`
  `text_delta` (`.text`) or `thinking_delta` (`.thinking`).
- Without `--thinking-display summarized` every `thinking_delta` is empty (with
  `estimated_tokens`), and the final thinking block is
  `{"type":"thinking","thinking":""}`. With it, `thinking_delta` streams
  summarized text, and the final block carries that text with a `signature`.
  `showThinkingSummaries` in `--settings` changes neither (2.1.330).
- `api_message_id` identifies the message and `index` the block’s position
  within it.
- Subagent lines arrive as complete messages, without `stream_event`s.

**`assistant`.**

`message.{id, model, content[], usage}` plus `parent_tool_use_id` and
`session_id`.

- One API message arrives as several `assistant` lines sharing `message.id`,
  each carrying only its newest block (for example a thinking line, then a text
  line). A block's position among the lines sharing its `message.id` equals its
  `stream_event.index`; empty thinking blocks count, so text after them is
  index 1.
- Each split line repeats the same `usage`.
- `message.stop_reason` is always `null` here.
- The complete message repeats text and thinking already streamed as deltas.
- `tool_use` blocks: `id`, `name`, `input`. Claude-generated synthetic messages
  use `"model":"<synthetic>"`.
- `isMeta: true` marks notes Claude adds for the model.

The final text is in [`result.result`](#end-of-work).

## Tool calls

An `assistant` line carries a `tool_use` block with `id`, `name` and `input`.
A `user` line carries the result, whose `tool_use_id` matches that `id`.

- Tool result block (fragment):
  `{"type":"tool_result","tool_use_id":"...","is_error":false,"content":...}`.
  `content` is a string or an array of `text`, `image` (base64 or `url` source),
  `tool_reference` and other blocks.
- A Read of an image file answers with an array of one base64 `image` block,
  `{"type":"image","source":{"type":"base64","media_type":"image/png","data":"..."}}`,
  and no text (2.1.332, Haiku).
- An MCP tool result with `isError: true` arrives as a `tool_result` with
  `is_error: true` and the result's text (2.1.328).
- Structured tool output is on the line as `tool_use_result` (in transcripts:
  `toolUseResult`). It belongs to the line, so it is ambiguous when one line
  carries several `tool_result` blocks.
- No record marks the start of a built-in tool's execution (2.1.351). In
  `bypassPermissions`, only the model message's closing `stream_event` lines
  came between a Bash `tool_use` and its `tool_result`. A `sleep 30` produced
  no record in the 1.5 seconds before the host interrupted it. In `default`
  mode, the host's `can_use_tool` answer was the only sign that a call was
  about to run.

Two [MCP](#mcp-servers) calls in one model message ran in parallel. The server
advertised both tools with `readOnlyHint: true` and received both calls before
answering either. Results arrived in completion order, not call order (2.1.348):

| Order | Claude stdout |
| --- | --- |
| 1 | `assistant` with `tool_use` for `mcp__probe__slow`. |
| 2 | `assistant` with the same `message.id` but a different `tool_use.id` for `mcp__probe__fast`. |
| 3 | `user` with the fast call's `tool_result`, before `message_stop`. |
| 4 | `user` with the slow call's `tool_result`, after `message_stop` and before the next model message. |

For calls in successive steps of one turn (2.1.331, Haiku):

1. `tool_use` for `send_message`, then the server's answer, then `tool_result`.
2. `tool_use` for `list_sessions`, then its answer and `tool_result`.

### Built-in tools

Observed in 2.1.319:

`Bash{command,description}`, `PowerShell`, `Monitor{command}`,
`Read{file_path,offset}`, `Write`, `Edit{file_path,old_string,new_string}`,
`NotebookEdit{notebook_path}`, `Glob{pattern,path}`, `Grep{pattern,path,glob}`,
`LSP{operation,filePath,line}`, `WebFetch{url,prompt}`, `WebSearch{query}`,
`Agent`/`Task{subagent_type,description,prompt}`, `Skill{skill,args}`,
`ToolSearch{query,max_results}`, `TodoWrite{todos}`, `TaskCreate`, `TaskGet`,
`TaskList`, `TaskUpdate`, `TaskStop`, `CronCreate`, `CronDelete`, `CronList`,
`ScheduleWakeup{delaySeconds,reason,prompt}`, `EnterPlanMode`,
`ExitPlanMode{plan}`, `EnterWorktree`, `ExitWorktree`, `ListMcpResourcesTool`,
`ReadMcpResourceTool`, `ReadMcpResourceDirTool`, `ListAgents{cursor}`,
`SendMessage{to,message,summary,notify_when_idle}`, `PushNotification{message}`,
`AskUserQuestion{questions}`.

## End of work

`{"type":"command_lifecycle","command_uuid":"<your uuid>","state":"started"}`
marks a prompt taken into a turn. The same line with `queued` marks a prompt
received but not yet taken, which a prompt written during a turn gets at once;
with `cancelled` a prompt an interrupt dropped or stopped; and with `completed`
a prompt whose turn finished, around the turn's `result`. A prompt steered into
a turn completes before the turn's original prompt (2.1.328).

`result` ends a model turn but does not mean Claude is idle. With a background
subagent:

1. The main `result` arrives while the subagent runs. Subagent lines continue.
2. A new `system/init` starts an automatic main turn.
3. Its `result` is followed by an empty bookkeeping `result`.
4. `session_state_changed idle` arrives.

- Anthropic's [SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript)
  allows repeated states and either order of `idle` and `result`. In the probes
  that saw both, `result` came first. `command_lifecycle` names its prompt;
  `idle` names nothing.
- `idle` marks the end of the turn and can arrive directly after a cancellation.
  A background subagent can still be waiting for a permission answer after a
  main-thread `result`.
- A resumed conversation can start a turn during startup, for example to handle
  a background task notification.
- A resumed process starts its restored schedules once its SessionStart hooks
  finish, whether or not the host has sent `initialize`. Without `initialize` a
  due job runs a full turn, approval requests included, and the hooks
  `initialize` would declare are not called. `interrupt` before `initialize`
  stops such a turn exactly as after it. A host that writes `initialize` at
  spawn gets the response before any scheduled turn (2.1.331).

**Repeated turns (2.1.355).** Three processes ran 380 turns each, 412 of the
1,140 interrupted. The probe counted a turn as over after a final
`command_lifecycle` for each prompt and a `result` for the last prompt started.
In eight cases that preceded the interrupt reply. No text or call appeared on
stdout outside a turn, and no uninterrupted turn ended before its answer.
Of 1,001 MCP calls, 120 reached the server during a later turn when the server
had been suspended. No call ID repeated. Matching each ID to the turn that
showed it agreed with the turn label in the arguments in every case. This
probe used no steers and at most two parallel calls.

**`result` fragment.**

```json
{"type":"result","subtype":"success","is_error":false,"result":"<final text>","terminal_reason":"completed",
 "session_id":"...","total_cost_usd":0.0058,"num_turns":1,"duration_ms":0,
 "usage":{},"modelUsage":{"claude-haiku-5-5":{"contextWindow":1000000}}}
```

- `terminal_reason` values seen: `completed`, `aborted_tools`,
  `aborted_streaming`, `model_error`, `api_error`. An `aborted` reason marks an
  interrupted turn; the reason alone does not identify who stopped it.
- `subtype` values: `success`, `error_during_execution`, `error_max_turns`.
- `is_error: true` can occur with `subtype: "success"`, e.g. `"result":"API
  Error: 529 overloaded","terminal_reason":"model_error"`; `api_error` also
  comes with it, for authentication and provider errors.
- Error text is in `result`, or in `errors[]` when `result` is empty. `errors`
  can hold diagnostics such as `"[ede_diagnostic] result_type=user
  last_content_type=n/a stop_reason=tool_use"`.
- An empty bookkeeping result (`"result":""`, no `terminal_reason`) can follow
  an automatic turn.
- A local command can return text in a successful `result` without any
  `text_delta` lines, as `/cost` and `/effort` usage do (2.1.328).
- `total_cost_usd` is a running total for the process.
- `modelUsage` is cumulative, keyed by resolved model ID, and gains an entry per
  model used (including subagents' and after model switches).

## Interrupt

`interrupt` during a running Bash tool produces:

1. `control_response` for the interrupt.
2. The running tool's `tool_result`, `is_error: true`, text starting "The user
   doesn't want to proceed with this tool use…".
3. Synthetic `user` text `[Request interrupted by user for tool use]`.
4. `result` with `subtype:"error_during_execution"`, `is_error:true`,
   `terminal_reason:"aborted_tools"`.
5. `session_state_changed idle`.

The stopped turn stays in the transcript.

In 2.1.351, a `command_lifecycle cancelled` for the prompt came between
steps 4 and 5. The tool result's text continued past the rejection wording:

> The user doesn't want to proceed with this tool use. The tool use was
> rejected (eg. if it was a file edit, the new_string was NOT written to the
> file). STOP what you are doing and wait for the user to tell you how to
> proceed. Correction to the text above: this call was stopped while running,
> not refused before it ran. It may have run in part or in full, and its
> changes may have been written. No permission prompt was involved. Work it
> started elsewhere (a remote command, a background process) may still be
> running, so check before starting the same work again. The instruction to
> stop and wait still stands.

The line's `tool_use_result` was `"User rejected tool use"`.

`interrupt` while a text answer streamed (2.1.351), after two `text_delta`
records:

1. A successful `control_response` with `{"still_queued":[]}`.
2. An `assistant` line with the text streamed so far, then the message's
   closing `stream_event` lines.
3. Synthetic `user` text `[Request interrupted by user]`.
4. `result` with `subtype:"error_during_execution"`, `is_error:true` and
   `terminal_reason:"aborted_streaming"`.
5. `command_lifecycle cancelled` for the prompt, then `session_state_changed idle`.

With `Write` waiting for a `can_use_tool` answer, the host sent `interrupt`
instead of answering. Claude did not create the file. After the model's
`message_stop` and `rate_limit_event`, stdout carried (2.1.348):

1. `control_cancel_request` with the permission request's `request_id`.
2. A successful `control_response` with the interrupt's `request_id` and
   `{"still_queued":[]}`.
3. `session_state_changed running`.
4. A `tool_result` with the `Write` call's ID and `is_error: true`, followed by
   `user` text `[Request interrupted by user for tool use]`.
5. `result` with `subtype:"error_during_execution"`, `is_error:true` and
   `terminal_reason:"aborted_tools"`.
6. `command_lifecycle cancelled` for the prompt, then `session_state_changed idle`.

The next prompt in that process returned `READY` with `terminal_reason:"completed"`
(2.1.348).

With an MCP call waiting on its server (2.1.354, stdio and HTTP alike),
`interrupt` gave the `control_response`, the call's error `tool_result`, the
synthetic `user` text, `result` with `aborted_tools`, `command_lifecycle
cancelled` and `idle`. Claude did not wait for the server. It sent
`notifications/cancelled` with the call's `requestId`, and ignored the
server's later answer to that call.

**A call can reach its server after its turn has ended (2.1.354).** The server
process was stopped with SIGSTOP before a call. Claude reported the `tool_use`,
was interrupted and reported `idle`, then took the next prompt and issued its
call. When the server resumed, it received the first turn's `tools/call`, its
`notifications/cancelled`, then the second turn's `tools/call`, over stdio and
HTTP alike. In 120 interrupts sent within 3 ms of a call, with the server
running, no call arrived late.

`interrupt` with `cancel_queued` 0–14 ms after a prompt (2.1.354, 60 tries)
always ended with `command_lifecycle cancelled` for the prompt, then `idle`. In
4 tries the prompt was never `started` and there was no `result`.

For a prompt Claude had received but not taken (2.1.328 unless marked):

| Request | Order |
| --- | --- |
| `interrupt` | Reply `{"still_queued":["<uuid>"]}`, then `command_lifecycle started`, synthetic `user` text `[Request interrupted by user]`, `result` with `terminal_reason:"aborted_streaming"` and no API call, `command_lifecycle cancelled`, `idle`. |
| `interrupt` with `cancel_queued: true` | `command_lifecycle cancelled`, reply `{"still_queued":[],"cancelled":["<uuid>"]}`, `idle`. No turn or `result`. |
| Same request while an MCP call is held (2.1.355) | `command_lifecycle cancelled` for a queued prompt and the reply, 6 ms after the request and with the call still unanswered. Then an error `result` with `terminal_reason:"aborted_tools"`. |
| Same request just as Claude takes the prompt | Claude stops it at once as without `cancel_queued`: `command_lifecycle started`, an error `result`, then `idle`. |
| Same request with a prompt queued during a running turn | `command_lifecycle cancelled` for the queued prompt, reply `{"still_queued":[],"cancelled":["<uuid>"]}`, then the running tool's error, synthetic interruption text and error `result` as for Bash above. `command_lifecycle cancelled` for the running turn's prompt, then `idle`. |

### What the next request contained (2.1.355)

After `interrupt`, the next request included partial text, finished thinking
followed by partial text, and a finished call and its result when interrupted
in the following step. During unfinished thinking it kept only the prompt.
Each case was tried five times. Continuing the process and resuming in a new
one gave the same results. This differs from [SIGTERM during output](#conversations).

**A steer already taken could move behind the next prompt.** When interrupted
after Claude took a steer but before the model answered, Claude could put the
steer after the new prompt with the wrapper `The user sent a new message while
you were working`. The steer was not taken a second time. Two probes measured
order in the request and which prompt the scripted provider answered:

| After interrupt | Steer before new prompt | Script answered old steer |
| --- | --- | --- |
| Same process | 1 of 11 | 26 of 44 |
| New process with `--resume` | 18 of 18 | 0 of 34 |

A [host hook](#host-hooks) showed similar reordering without a steer.

## Permissions

Permission modes: `manual` (alias `default`), `auto`, `acceptEdits`, `plan`,
`dontAsk`, `bypassPermissions`. In `auto`, requests the classifier rejects never
reach the host.

`can_use_tool` request fragment:

```json
{"type":"control_request","request_id":"1561f8fc-...","request":{"subtype":"can_use_tool",
 "tool_name":"Bash","display_name":"Bash","title":"...","description":"...",
 "input":{"command":"echo hi there","description":"..."},
 "permission_suggestions":[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"echo hi *"}],
                            "behavior":"allow","destination":"localSettings"}],
 "suppress_always_allow_rule":false,"decision_reason_type":"subcommandResults","tool_use_id":"toolu_..."}}
```

An MCP tool's request also carries `mcp_server` `{name, source}` and
`display_name`.

In `manual`, Claude runs `Read`, read-only Bash such as `ls -la`, `cat`, `find`,
`grep`, and `git status`, and calls a settings `allow` rule matches, without a
request, and asks for `touch`, `rm`, `rm -f`, and `Write` (Haiku, 2.1.332).

In `manual`, `Read`, `Glob`, and `Grep` outside the working directory send
`can_use_tool`, as does `Write` inside it. Observed inputs (Haiku, 2.1.345):

| `tool_name` | `input`                                                             |
| ----------- | ------------------------------------------------------------------- |
| `Read`      | `{"file_path":"/etc/hosts","limit":1}`                              |
| `Glob`      | `{"pattern":"*.conf","path":"/etc"}`                                |
| `Grep`      | `{"pattern":"localhost","path":"/etc/hosts","output_mode":"count"}` |
| `Write`     | `{"file_path":"/private/tmp/f3probe/notes.txt","content":"hi"}`     |

Order on stdout:

1. `assistant` with the `tool_use`.
2. `session_state_changed requires_action`.
3. `control_request` with `subtype:"can_use_tool"`.
4. `session_state_changed running` after the answer.

Claude kept a `Write` request pending for 240 seconds in one run and 600
seconds in another (2.1.348). Neither request timed out or repeated. In both
runs Claude echoed the host's `allow` response on stdout before returning to
`running`, created the file with the requested contents and finished with
`terminal_reason:"completed"`. An [interrupt](#interrupt) instead withdrew
the pending request.

Allow, with the original input byte-for-byte as `updatedInput` (fragment):

```json
{"type":"control_response","response":{"subtype":"success","request_id":"<id>","response":{
  "behavior":"allow","updatedInput":<the original input, byte-for-byte>,
  "toolUseID":"toolu_...","decisionClassification":"user_temporary"}}}
```

"Allow always" is `"decisionClassification":"user_permanent"` plus
`"updatedPermissions": <permission_suggestions>`. The suggestions'
`destination` is typically `localSettings`, so this writes
`.claude/settings.local.json`.

Deny (fragment):

```json
{"behavior":"deny","message":"Permission denied by client","toolUseID":"toolu_...","decisionClassification":"user_reject"}
```

A deny becomes a tool error whose text is the deny's `message`, and the model
continues. Text typed by the user goes in `message` and reaches the model as
written; a deny with `"message":"Do not create files."` produced this fragment:

```json
{"type":"tool_result","content":"Do not create files.","is_error":true,"tool_use_id":"toolu_..."}
```

Setting `interrupt: true` on the deny stops the turn instead.

The same three calls in three modes, run from the project directory (2.1.351).
"Asked" means a `can_use_tool` request, which the host denied:

| Mode | `Write` in the project | Bash `touch b.txt` | `Write` outside the project |
| --- | --- | --- | --- |
| `acceptEdits` | Ran | Ran | Asked |
| `bypassPermissions` | Ran | Ran | Ran |
| `dontAsk` | Denied | Denied | Denied |

In `dontAsk`, Claude sent no `can_use_tool`. Each call produced a
[`permission_denied`](#startup) record and an error `tool_result` that began
`Permission to use Write has been denied because Claude Code is running in
don't ask mode.`, and the model continued.

## Questions

`AskUserQuestion` arrives twice: as an assistant `tool_use` and as `can_use_tool` with
`tool_name:"AskUserQuestion"` and `"requires_user_interaction":true`.

Input: `questions[]` (1–4), each `{question, header (≤12 chars), options:
[{label, description}] (2–4), multiSelect}`.

An allow whose `updatedInput` is the original input plus `answers`, keyed by
question text, answers all the questions at once (fragment):

```json
{"behavior":"allow","updatedInput":{"questions":[...],"answers":{"Which color?":"Red","Which sections?":"Introduction, Conclusion, Appendix"}}}
```

- An answer is an option label or free text. A multi-select answer joins labels
  and free text with `", "`.
- The tool result joins the `"<question>"="<answer>"` pairs in `answers` with
  `", "`:
  - every answer an option label, or for multi-select every part a label: `Your
    questions have been answered: "Which color?"="Red". You can now continue
    with these answers in mind.`
  - any free text: `The user answered: "Which color?"="Teal". Read the answers
    carefully — they may request clarification, changes, or that you not proceed
    — and follow what they actually say.`
  - no answers: `The user did not answer the questions.`
- `--disallowedTools AskUserQuestion` makes Claude ask in plain text instead.

## Background work and schedules

- Background Bash, Monitor and background subagents appear in
  `background_tasks_changed`. A task's tool call gets its `tool_result` when the
  task starts; the task ends at its `task_notification`, and a turn's `result`
  does not end it.
- When a task ends:
  1. `task_updated`.
  2. `task_notification`.
  3. `background_tasks_changed` without the task.
  4. A turn Claude starts itself with no user prompt.
- A background Bash call in 2.1.351, with the default
  `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING`: `background_tasks_changed` and
  `task_started` came before the call's `tool_result`, and the turn ended with
  `result`, `command_lifecycle completed` and `idle` while the task ran. When
  the task finished, `task_updated`, `task_notification` (`completed`) and
  `background_tasks_changed` were followed by `session_state_changed running`,
  `system init`, a model request, `result` and `idle`, with no
  `command_lifecycle` record.
- `background_tasks_changed` can arrive before the `task_started` that maps
  `task_id` to `tool_use_id`.
- The Stop hook reports pending schedules. With
  `"hooks":{"Stop":[{"hookCallbackIds":["stop"]}]}` in `initialize`, at the end
  of each completed turn, before `result` and `idle`, Claude sends
  `{"type":"control_request","request_id":"<id>","request":{"subtype":"hook_callback","callback_id":"stop","input":{"hook_event_name":"Stop","background_tasks":[],"session_crons":[{"id":"4dc9d149","schedule":"*/30 * * *
  *","recurring":true,"prompt":"say hi"}]}}}` and waits for
  `{"type":"control_response","response":{"subtype":"success","request_id":"<id>","response":{}}}`.
  - `session_crons` is the complete list of `CronCreate` jobs, `ScheduleWakeup`
    wakeups and `/loop` jobs, including those a foreground subagent created;
    `[]` means none. A wakeup appears as a one-shot entry whose cron string
    encodes its fire minute. Each `prompt` is capped at 1000 characters.
  - `SubagentStop` (same declaration shape) carries the same field when a
    subagent finishes.
  - A turn that ends by interrupt or error sends no Stop callback (an API error
    fires `StopFailure`, which has no `session_crons`), and a resumed process
    reports its restored jobs only when its first turn ends. No startup line,
    `initialize` response included, names them (2.1.331).
  - A fired one-shot job or wakeup is gone from the list at the end of its fire
    turn.
- The tool calls and their structured results describe each schedule:
  - `CronCreate` input `{cron, prompt, recurring?, durable?}`, result `{id,
    humanSchedule, recurring, durable?, nextFireAt, maxAgeMs?}` (epoch ms;
    `maxAgeMs` on recurring jobs).
  - A `/loop` with an interval schedules its job with a main-thread `CronCreate`
    call (2.1.331).
  - `CronDelete` input `{id}`.
  - `ScheduleWakeup` input `{delaySeconds?, reason?, prompt?, stop?}`, result
    `{scheduledFor, clampedDelaySeconds, wasClamped, stopped?,
    cancelledWakeups?}`.
  - Times may be floats.
- Rules: recurring jobs expire 30 days after creation (2.1.331, the result's
  `maxAgeMs`), deleted after their final fire; a one-shot job is done once a
  turn starting at or after its fire time ends; in `-p` mode a dynamic `/loop`
  ends when a wakeup turn schedules nothing (2.1.327);
  `ScheduleWakeup{stop:true}` clears wakeups only once its result is successful.
- A turn Claude starts for a schedule carries `wakeup_source` on its
  `command_lifecycle` `started` line: `schedule_wakeup` for a cron job, or
  `loop_wakeup` with `scheduled_for` (epoch ms) for a dynamic `/loop` wakeup.
- `CronCreate` with `durable:true` returns `durable:false` (2.1.327, 2.1.331);
  durable persistence is unavailable.
- `claude --resume` restores unexpired main-thread recurring jobs and future
  one-shot jobs, not wakeups or jobs created by subagents. Durable jobs of other
  sessions in `.claude/scheduled_tasks.json` are not visible. The transcript's
  only record of a job is its `CronCreate` call and result, and a restored job
  keeps its `id` across successive resumes. A missed fire is not caught up: a
  recurring job next fires at its next scheduled time (2.1.331).

## Subagents

- Subagent lines carry `parent_tool_use_id` (the `Agent`/`Task` tool_use ID),
  and also `agent_id`, `subagent_type`, `task_description`.
- They interleave with main-thread streaming and continue after the main
  `result`.
- The `Agent` tool can return immediately ("Async agent launched successfully…
  agentId… output_file…"); its findings arrive later in an automatic main turn.
- A subagent tool requiring permission arrives as an ordinary `can_use_tool`.
- `--forward-subagent-text` forwards subagent text, which is otherwise not
  streamed.

## MCP servers

- `--mcp-config` accepts inline JSON. Shape:
  `{"mcpServers":{"<name>":{"command":"/abs/path","args":[],"env":{}}}}`. MCP
  tools are named `mcp__<server>__<tool>`. The servers it names are added to the
  user's, plugin and claude.ai servers, which keep loading without
  `--strict-mcp-config`; an added server reports `source: "dynamic"`.
- When tool search is on, MCP tools are deferred: the model sees only their
  names until it calls `ToolSearch`, and the transcript lists them in a
  `deferred_tools_delta` attachment. `ToolSearch` with `select:<name>` needs
  no approval. A resumed conversation that already loaded the tool can call
  it without another search. `"alwaysLoad": true` in a server's
  `--mcp-config` entry sends that server's full tool schemas with the first
  request instead (2.1.345).
- `--allowedTools=mcp__<server>__<tool>` pre-approves one MCP tool; several go
  comma-separated in one flag. `--allowedTools` auto-approves without
  restricting the tool catalog; `--tools` restricts built-in tools and does not
  cover MCP tools.
- An MCP `tools/call` request carries
  `"_meta":{"claudecode/toolUseId":"<id>","progressToken":<n>}`, where `<id>` is
  the `id` of the call's `tool_use` on stdout (2.1.331).
- An MCP tool's text result of about 38,000 characters reaches the model whole,
  and the `tool_result` the stream reports carries all of it (2.1.329).

In 2.1.353, a startup probe used `--tools=`, `--strict-mcp-config` and a
single stdio server with 18 tools. Before any prompt, the `mcp_status`
control response listed one connected server in `mcpServers`. Its `tools`
array contained all 18 names without the `mcp__<server>__` prefix. The probe
did not send a provider request or execute a tool.

In 2.1.354, `mcp_status` sent as the first line, with or without `initialize`,
was answered only once an `alwaysLoad` server had connected or failed. A failed
server's entry had `status: "failed"` and an `error`. `${NAME}` in a server's
`headers` was filled in from Claude's environment.

In 2.1.358, against a loopback provider, a stdio server with `alwaysLoad` left
`initialize` unanswered for 8 or 22 seconds. Claude answered the host's own
`initialize` before the server was up, but held the first prompt's request until
it was, and that request had the server's tools. This was with
`MCP_CONNECT_TIMEOUT_MS` unset. Of 6,000 characters of a server's `instructions`,
the model got 4,096.

When the host interrupted a turn with a stdio call unanswered, the server got
`notifications/cancelled` with the call's `requestId`. When Claude got SIGTERM, it
sent the server SIGINT (2.1.358).

How long an HTTP MCP server could leave a `tools/call` unanswered (2.1.354):

| Response while waiting | Claude gave up after |
| --- | --- |
| No headers yet | 60 seconds, `The operation timed out` |
| `text/event-stream` headers, then nothing or comments | 300 seconds, `sent no response or progress for 300s` |
| Either, with `"timeout": 604800000` on the server's `--mcp-config` entry | Not within the 400 seconds tried; both calls succeeded |

Claude also abandoned an HTTP call by closing its connection without sending
`notifications/cancelled` (2.1.354).

The stdio server `probe` saw this handshake (2.1.348):

1. `server/discover` with protocol version `2026-07-28` in `params._meta`.
   The server returned an empty result object.
2. `initialize` with `protocolVersion:"2025-11-25"`, `clientInfo.name` set to
   `claude-code`, and `roots` and `elicitation` capabilities. The server echoed
   the protocol version and advertised `tools`.
3. `notifications/initialized`, then `tools/list`.

No `mcp__probe__wait` call timed out with the server's reply delayed by 150,
300 or 900 seconds in separate runs (2.1.348). In each, the server received one
`tools/call` for `wait` and sent no progress notifications. The `tool_result`
carried the server's `wait done` text and the turn ended with
`terminal_reason:"completed"`.

While the server stayed silent, Claude emitted `tool_progress` on stdout every
30 seconds (5, 10 and 30 records respectively, 2.1.348). Each record carried
`heartbeat:true` and `elapsed_time_seconds`. Its `parent_tool_use_id` was the
call's `tool_use.id`; its own `tool_use_id` appended `-heartbeat-0`,
`-heartbeat-1`, and so on.

## Instructions and customization

### Host hooks

`initialize` can declare hooks that Claude asks the host to run (2.1.354):

```json
{"subtype":"initialize","hooks":{"PreToolUse":[{"hookCallbackIds":["pre"]}]}}
```

- Claude sent each as a `control_request` with `subtype: "hook_callback"`, the
  `callback_id` and an `input`, and held the prompt or tool call until the
  host's `control_response`. An interrupt withdrew an unanswered `PreToolUse`
  with `control_cancel_request`, and the call never reached the MCP server.
- `PreToolUse` input carried the `tool_use_id` that the MCP request repeats in
  `claudecode/toolUseId`. It and `UserPromptSubmit` carried `prompt_id`, which
  Claude makes up: it is not the prompt's `uuid`. A steer kept the `prompt_id`
  of the turn it joined.
- With `--settings '{"disableAllHooks":true}'`, a project's own hook did not
  run and the host's hooks still did.

In 2.1.355 a host `PostToolBatch` hook also ran with `disableAllHooks: true`.
Its `additionalContext` reached the model as a system message beginning
`PostToolBatch hook additional context:`. It arrived in the same turn in all
115 uninterrupted trials. When the host interrupted 0–3 ms later, the context
came **after** the next prompt in 148 of 156 trials in the same process, but
before the prompt in all 59 trials with `--resume`. Each message was saved and
none appeared twice in context.

### Instruction files

Claude loads instruction files into an `instructions` attachment in its
transcript (2.1.335):

1. `$CLAUDE_CONFIG_DIR/CLAUDE.md` (or `~/.claude/CLAUDE.md`).
2. For each directory from `/` down to the working directory, its `CLAUDE.md`,
   `.claude/CLAUDE.md`, and `CLAUDE.local.md`, in that order.

When no directory on that path has any of those three, Claude loads each
one's `AGENTS.md` instead, root first; otherwise it loads no `AGENTS.md`.
A Git repository changes nothing.

Claude also keeps a memory of its own for each project, in
`$CLAUDE_CONFIG_DIR/projects/<encoded-cwd>/memory/`, and its system prompt tells
the model to write there. With `"autoMemoryEnabled": false` in `--settings`, no
request named its `MEMORY.md` (2.1.356).

### Skills and commands

- `--add-dir DIR` loads skills from `DIR/.claude/skills/`, not from
  `DIR/<name>/SKILL.md`.
- `--plugin-dir DIR`, where `DIR/.claude-plugin/plugin.json` is
  `{"name":"probe","version":"0.0.1"}` and `DIR/skills` is a symlink to a raw
  skills directory, loads each `<name>/SKILL.md` there. `initialize.commands`
  lists each as `{"name":"probe:<name>",...,"aliases":["<name>"]}` with its
  description prefixed `(probe) `, `system/init.skills` as `probe:<name>`, and
  `system/init.plugins` the plugin with `source: "probe@inline"`. The prompt
  `/probe:<name> <args>` runs the skill with `$ARGUMENTS` replaced by `<args>`. A
  `skills` symlink to a missing or empty directory loads the plugin with no
  skills; the process starts and answers prompts without warnings (2.1.334).
- A plugin skill's name is its frontmatter `name` when that is nonblank and has
  no whitespace, with the directory's name as an alias; otherwise it is the
  directory's name. Other characters are kept (`UpperCase`, `under_score`,
  `dot.name`, `colon:name`). A `SKILL.md` without frontmatter, or whose
  frontmatter is not valid YAML, is still a skill under its directory's name.
  Quoted values are unquoted, and a folded `description: >` joins its lines with
  spaces (2.1.334).
- `user-invocable: false` disables direct `/name` dispatch and leaves the skill
  out of `initialize.commands`, as does any other value but `true`, `yes`, `on`,
  or `1` in any case, including `no`, `off`, `0`, and an empty value (2.1.334);
  `disable-model-invocation: true` disables only model invocation.
- `system/init.slash_commands` and `.skills` carry names only; descriptions and
  argument hints come from `initialize.commands`.

## Usage and limits

- Context in use is `input_tokens + cache_read_input_tokens +
  cache_creation_input_tokens` of the latest main-thread assistant message.
- `result.modelUsage[<resolved model>].contextWindow` is that model's context
  window. `system/init.model` and main-thread `message.model` name the current
  model.
- Cost comes from [`result.total_cost_usd`](#end-of-work).
- `--max-budget-usd` (print only) is a client estimate that counts subagents and
  can overshoot.

**`rate_limit_event`.**

Earlier runs showed one event per turn, after the assistant message and before
the result; nothing before the first turn. The 900-second MCP turn (2.1.348)
had two: one after the tool call's `message_stop` and one after the final
answer's `message_stop`. Subscription auth only. Fragment:

```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1793767800,"rateLimitType":"five_hour",
 "overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,
 "unifiedWindows":{"five_hour":{"utilization":0.01,"resetsAt":1793767800,"status":"allowed"},
                   "seven_day":{"utilization":0.39,"resetsAt":1794193200,"status":"allowed"}}}}
```

`utilization` is a fraction; `resetsAt` is Unix seconds. Windows are 300 and
10080 minutes.

## Errors and exit

- A bad `--resume` prints a `result` before, or instead of, the `initialize`
  response, then exits 1 (fragment):
  ```json
  {"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"1111...","total_cost_usd":0,"modelUsage":{},
   "errors":["No conversation found with session ID: 1111..."]}
  ```
  No `session_state_changed` precedes it (2.1.331). In 2.1.351 the `result`
  was the only stdout line, with no `initialize` response, and stderr carried
  the same `No conversation found` message.
- Claude can exit before reading `initialize`; the write can then fail with
  EPIPE while the error result is still readable.
- Claude can emit an error `result` while a prompt is waiting to enter a turn.
- Failures can appear as plain text on stdout: `Not logged in · Please run
  /login`, `API Error: Connection refused`, or an unknown-model message (exit
  1).
- With stream-json input and no credentials in a fresh `HOME` and
  `CLAUDE_CONFIG_DIR` (2.1.351), stdout carried no plain text. `initialize`
  succeeded, and the prompt was taken as usual (`command_lifecycle started`,
  `system init`). Then came a synthetic `assistant` (`model: "<synthetic>"`), a
  `result` with `subtype:"success"`, `is_error:true`,
  `terminal_reason:"api_error"` and `result` `Not logged in · Please run
  /login`, `command_lifecycle cancelled` and `idle`. Stderr was empty. The
  process exited 1 once stdin closed.
- An invalid option prints only on stderr, with empty stdout, and exits 1:
  `error: option '--permission-mode <mode>' argument 'acceptEdit' is invalid.
  Allowed choices are acceptEdits, auto, bypassPermissions, manual, dontAsk,
  plan.`
- A child that inherits an output descriptor can delay EOF after Claude exits.
- Claude's final lines can still be buffered when the process exits.

## Other modes

### Loopback provider

The 2.1.351 probes ran `claude -p` with this environment and no other
`ANTHROPIC_` or `CLAUDE_` variables:

| Variable | Value |
| --- | --- |
| `ANTHROPIC_BASE_URL` | `http://127.0.0.1:<port>` of a local HTTP server |
| `ANTHROPIC_API_KEY` | A dummy key |
| `HOME`, `CLAUDE_CONFIG_DIR` | Fresh empty directories |
| `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` | `1` |

Claude needed no login or onboarding. Against the server it sent:

- `HEAD /api/hello` at startup, with user agent `Bun/1.5.0`.
- One `POST /v1/messages?beta=true` per model call, with `stream: true`, the
  model in the body, an `anthropic-beta` header beginning
  `claude-code-20250219` and the [tool catalog](#flags) in `tools`.

No other request reached the server: no token counting, titles or other side
calls. The server answered with the standard Messages streaming events
(`message_start`, `content_block_start`, `content_block_delta` with
`text_delta` or `input_json_delta`, `content_block_stop`, `message_delta`,
`message_stop`). Claude streamed them as `stream_event` lines, ran the
`tool_use` blocks and sent their results in the next request.

The process's TCP connections were sampled with `lsof` every 50 ms:

- Default: besides the loopback server, connections to `160.79.104.10:443`
  (the address `api.anthropic.com` resolved to) and `34.149.66.165:443`
  (`http-intake.logs.us5.datadoghq.com`).
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`: no `HEAD /api/hello`, and the
  sampling saw no connection at all, not even the loopback one, so a short
  connection could have fallen between samples.

### One-shot calls

A process with no session persistence, tools, MCP servers or slash commands:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
  --safe-mode --no-session-persistence --tools '' --disallowedTools 'mcp__*' \
  --strict-mcp-config --disable-slash-commands \
  --system-prompt 'Reply with only what the request asks for.' --model haiku --effort low
```

- `--bare` rejects subscription login (bare accepts only `ANTHROPIC_API_KEY` or
  `apiKeyHelper`). `--safe-mode` keeps the normal login and skips CLAUDE.md,
  AGENTS.md and hooks.
- `--tools ''` leaves MCP tools; `--disallowedTools 'mcp__*'` removes them. With
  these flags `init` reports empty `tools`, `mcp_servers` and `skills`.
- `--no-session-persistence` does not stop global cache or telemetry writes.
- Structured output: `--output-format json --json-schema '<schema>'` returns
  `structured_output` in the result (with `num_turns: 2`, `stop_reason:
  "tool_use"`).
- `--output-format json` with the prompt on stdin, in place of stream-json,
  prints one `result` object. An unknown model gives a `result` with `is_error:
  true` and its reason in `result`, and exits 1 (2.1.331).
- Concurrent one-shot calls can run in parallel.
