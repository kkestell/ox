---
covers: >-
  Observed Claude Code CLI launch, stream-json records, and behavior.
does_not_belong:
  - How Ox uses Claude Code, or behavior without an observed version.
---

# Claude Code stream-json

Keep these notes up to date as we learn more about Claude Code.

These observations are for Claude Code 2.1.351. Ur's
`docs/harnesses/claude-code.md` at `b99f8d8` records the macOS probes. Most used
a scripted loopback provider and fresh projects, `HOME`, and
`CLAUDE_CONFIG_DIR`; one used the user's subscription and settings. The scripted
runs show protocol order, not what a model chooses to do. Steering observations
also draw on Ox's probes.

## Launch and startup

The probes ran `claude -p --input-format stream-json --output-format stream-json
--verbose` over pipes. With `ANTHROPIC_BASE_URL` set to the local provider and a
dummy `ANTHROPIC_API_KEY`, no login was needed. The provider received `HEAD
/api/hello` at startup and one streaming `POST /v1/messages?beta=true` per model
request. Setting `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` suppressed the
startup HEAD.

Without credentials, `initialize` still succeeded. The first prompt produced a
synthetic assistant record and a `result` with `subtype: "success"`, `is_error:
true`, `terminal_reason: "api_error"`, and `Not logged in · Please run /login`.
The prompt was cancelled, the session went idle, and stdin EOF produced exit 1.
A nonexistent `--resume` ID produced just the error `result` on stdout and the
error message on stderr, then exit 1.

## Models and effort

`initialize` lists model choices but does not give the effective choice.
`get_settings` works as the first request without initialization and reports
`applied.model` and `applied.effort`. Without an explicit model or user
settings, the sampled default resolved to `claude-opus-5-5`.

`apply_flag_settings` changes model and effort. It accepted an unknown model ID,
ignored an unknown effort, and reset effort to default on `null`. After one
turn, changing the model emitted a replayed `local_command_run` user record
before the success reply. Applied while a tool result was pending, the model
changed on the next request of that turn, but effort changed on the next turn.
`set_model` replies with `response.model`.

## Prompt uptake and tool records

- A `system` status record with `status: "requesting"`, `user_message_uuids`,
  and `written_at` preceded each model request, including requests after tool
  results. When enabled, `session_state_changed running` preceded the turn's
  `system init`.
- Two `priority: "next"` inputs written during a tool call both reported
  `command_lifecycle started` before the next assistant output. With no tool
  calls left, three waiting UUIDs started together after the current `result`,
  before one new response. Of four inputs written to an idle process, the first
  started alone.
- `system init` listed both immediately available and deferred tools. The first
  provider request listed a smaller set plus `DeferredToolPlaceholder`, with the
  deferred tools described for `ToolSearch`. With an explicit `--tools` list and
  `--strict-mcp-config`, `init` listed those tools and no MCP servers in the
  probe; the provider request still included the placeholder, and `init` still
  listed built-in skills.
- There was no built-in tool execution-start record. In `default` mode the
  host's answer to `can_use_tool` was the only sign that the call was about to
  run. In `dontAsk` mode denied calls produced `permission_denied` followed by
  an error `tool_result`, with no `can_use_tool` request. The denial record
  included `tool_name`, `tool_use_id`, `decision_reason_type`, and `message`.
- A background Bash call returned its tool result and the turn went idle while
  the task ran. Completion emitted task notifications and started a new model
  turn without a `command_lifecycle` record. With
  `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, `run_in_background` was absent from
  the Bash schema and still passing it caused a validation error.

## Interrupt and resume

During streamed text, `interrupt` returned `still_queued: []`. Claude emitted an
assistant record with the text so far, then synthetic user text `[Request
interrupted by user]`, an error `result` with `terminal_reason:
"aborted_streaming"`, `command_lifecycle cancelled`, and `idle`. During a
running Bash call the tool result started with rejection wording but clarified
that execution had been stopped, not denied before starting; effects might
already have occurred.

- SIGTERM after `initialize` but before any prompt left no conversation
  transcript. `--resume` failed, while a fresh `--session-id` with the same ID
  worked.
- After one finished turn, reusing `--session-id` failed with `Session ID … is
  already in use`; `--resume` recovered the exchange.
- SIGTERM after prompt uptake and `status: "requesting"` left the prompt in the
  transcript. On resume, the next request included it with a synthetic assistant
  `No response requested.` and the new prompt. Killing the process after two
  text deltas also discarded the partial answer.
