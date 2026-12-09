---
owns: >-
  Pi's RPC mode as observed: its launch flags, records, commands, and behavior,
  each with the version it was observed in.
leaves:
  ../architecture.md: How Ox drives Pi.
  ../protocol.md: What Ox serves its clients.
---

# Pi

Observed with Pi 1.5.2. Pi's own reference is its RPC documentation, installed
with Pi in `docs/rpc.md`, `docs/rpc-commands.md`, `docs/json.md`, and
`docs/rpc-extension-ui.md`. See [the Pi agent](../architecture.md#the-pi-agent)
for how Ox uses this protocol.

## Launch

Launch a persistent RPC process in the session's directory:

```sh
pi --mode rpc --provider P --model M --thinking L -e <Ox's extension> \
  --append-system-prompt <Ox's instructions> [--session | --fork <session file>]
```

The model ID `P/M` is split at its first `/`, so `openrouter/z-ai/glm-5.3-flash`
selects provider `openrouter` and model `z-ai/glm-5.3-flash`. Pi loads the
user's providers and logins, settings, extensions and packages, MCP servers,
skills, and context files beside Ox's extension. A provider or model Pi does not
know ends the process at once with exit status 1 and its reason on stderr, such
as `Error: Unknown provider "nope". Use --list-models to see available
providers/models.`

Each line of stdout is one JSON record: a `response` to a command, a session
event, or an `extension_ui_request`. Pi dispatches each line of stdin as it
arrives, without waiting for the previous command. `clear_queue` and
`extension_ui_response` complete when dispatched, so lines written in order take
effect in order; a `prompt`'s checks run asynchronously, so a second `prompt`
written before the first one's response can overtake it.

## State

`get_state` answers at once with the model (`provider` and `id`), the
`thinkingLevel`, the `sessionFile`, and the `messageCount`. Pi writes the
session file at the conversation's first `message_end`, the user message's.

## Context usage

`get_session_stats` answers with `contextUsage`: `tokens`, `contextWindow`, and
`percent`, Pi's own estimate of the context in use. `contextUsage` is left out
when Pi has no model or window, and `tokens` and `percent` are `null` after a
compaction until the next assistant response reports usage.

## Context files

Pi loads one instruction file from the agent directory (`PI_CODING_AGENT_DIR`,
or `~/.pi/agent`), then one from each directory from `/` down to the session's,
in that order. In each directory it takes the first of `AGENTS.override.md`,
`AGENTS.md`, and `CLAUDE.md` that exists.

## Models and thinking levels

`get_available_models` lists only the models of providers Pi has a login or key
for. `set_model` selects one and picks its own thinking level, and
`get_available_thinking_levels` lists the levels Pi offers for the selected
model, `["off"]` for a model without reasoning. A `--thinking` level the model
does not offer is lowered silently, and a partial `--model` name can select
another model. `get_state` reports the actual choices. RPC `set_model` does not
change Pi's saved defaults.

## Prompts and steers

A `prompt` with `streamingBehavior: "steer"` starts a run when Pi is idle
(`disposition: "started"`) and is queued during a run (`"queued"`). An extension
command consumes it (`"handled"`) and starts no run. Pi refuses a prompt during
compaction.

A run emits `agent_start`, then per assistant turn a `message_start` and
`message_end` for each message. Each run begins with a `role: "system"` message,
which is not an input. Pi delivers each queued steer as a `role: "user"`
message, one per assistant turn, oldest first. `message_update` carries
`text_delta` and `thinking_delta` events. `tool_execution_start` precedes the
call's approval, and `tool_execution_end` carries its `result.content` text and
image blocks and `isError`. A nested call's events carry `parentToolCallId`, and
its `toolCallId` is its parent's, a slash, and a number. The last assistant
`message_end` carries `stopReason` (`stop`, `toolUse`, `error`, or `aborted`)
and an `errorMessage` for an error. `agent_settled` ends the run, with `aborted`
set when an abort ended it.

## Context commands

Pi 1.8.0 does not treat a plain `/name` as a skill invocation. Its native
`/skill:name` expands a skill body and appends arguments, without substituting
`$ARGUMENTS`. `--skill DIR` also skips a bare `SKILL.md`, and a skill in that
directory can lose a name collision to the user's `~/.agents/skills`.

Pi's `new_session` RPC switches to a new conversation; its response reports
whether the switch was cancelled. `get_state` reports the new session file and
the model and thinking level. The `compact` RPC compacts the current
conversation, taking optional `customInstructions` without starting a new
session. Ox calls these RPCs at a run boundary rather than sending slash
commands as `prompt` text.

## OpenAI progress updates

Ox's extension removes `reasoning.summary` from requests to `openai` without
changing reasoning effort. On the first request of a run and after 15 seconds
without nonblank `text_delta` output, its `before_provider_request` handler
appends a developer message asking for a brief progress update before further
tool calls. The reminder is not saved in Pi's conversation. This hook is
verified with Pi 1.8.0.

Progress is ordinary assistant text. Reminders are checked only between model
requests, so they cannot interrupt a long inference or tool call, and the model
may ignore them. Other providers and one-shot prompts are unchanged.

## Approval dialogs

An extension's `tool_call` handler that awaits `ctx.ui.input(title,
placeholder)` reaches the RPC client, after the call's `tool_execution_start`,
as:

```json
{"type":"extension_ui_request","id":"…","method":"input","title":"ox:tool_call","placeholder":"{\"tool_name\":\"bash\",\"tool_use_id\":\"toolu_…\",\"input\":{\"command\":\"echo hi\"}}"}
```

The client answers `{"type":"extension_ui_response","id":"…","value":"…"}`, or
`{"type":"extension_ui_response","id":"…","cancelled":true}`, which the handler
receives as `undefined`. Passed `{signal: ctx.signal}`, the dialog also resolves
as `undefined` when the run is aborted, and none opens once it has been. A
handler that returns `{block: true, reason}` makes the call's
`tool_execution_end` an error whose text is the reason, and the run goes on.
Fire-and-forget requests such as `setStatus` and `notify` expect no answer.

## Tools

`pi.registerTool` takes `parameters` as plain JSON Schema. Pi validates a call's
arguments against it before `tool_call`. A `tool_call` handler that changes
`event.input` in place changes what the tool runs with, unvalidated. Across
extensions, the first registration of a tool name wins, silently, and extensions
passed with `-e` load before the user's.

## Interrupt

`abort` alone takes the first queued steer into the aborted turn and leaves the
rest in Pi's queue for the next run. `clear_queue` and then `abort` drops them
all. `abort` answers after `agent_settled` with `aborted: true`. With an
approval dialog unanswered, `abort` never answers, so the client answers its
open dialogs first. When one assistant message makes several tool calls, Pi runs
the next call's `tool_call` handler before it checks the abort, so a dialog can
open after the client has written `abort`; the client cancels it.

## Resume

The session file's first line is a header that records the working directory the
session was created in, with symlinks resolved:

```json
{"type":"session","version":3,"id":"…","timestamp":"…","cwd":"/private/tmp/project"}
```

`--session <path>` resumes that session file in its recorded directory, whatever
the process's directory, and exits with status 1 when that directory no longer
exists: `Stored session working directory does not exist: …`. A path that does
not exist starts a new, empty session at that path, silently: `get_state`
reports `messageCount: 0`. Pi looks up session IDs per working directory.

`--fork <path>` copies the conversation into a new session file for the
process's directory, whether or not the recorded directory exists, and writes it
at once. `get_state` reports the new file and the copied `messageCount`.

## One-shot prompts

`pi -p --mode json` with `--no-session`, `--no-tools`, `--no-extensions`, and
the other `--no-*` flags reads the prompt from stdin and prints each session
event as a JSON line. The last assistant `message_end` holds the reply, with
`stopReason: "stop"`, or an `errorMessage`.

## Shutdown

`SIGTERM` starts an orderly shutdown in which Pi kills its tool processes; a
second signal exits at once.
