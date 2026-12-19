---
covers: >-
  Pi's RPC mode as observed: its launch flags, records, commands, and behavior,
  each with the version it was observed in.
does_not_belong:
  - >-
    How Ox uses Pi, including what Ox's extension does, which
    docs/dev/architecture.md covers.
  - >-
    Ox's own settings or behavior.
  - >-
    Behavior stated without the version it was observed in.
---

# Pi

Observed with Pi 1.5.2. Pi's own reference is its RPC documentation, installed
with Pi in `docs/rpc.md`, `docs/rpc-commands.md`, `docs/json.md`, and
`docs/rpc-extension-ui.md`. See [the Pi agent](../architecture.md#the-pi-agent)
for how Ox uses this protocol.

## Launch

Launch a persistent RPC process in the session's directory:

```sh
pi --mode rpc --provider P --model M --thinking L -e <extension> \
  --append-system-prompt <instructions> [--session <file> | --fork <file>]
```

`--provider` names the provider and `--model` its model. Pi loads the user's
providers and logins, settings, extensions and packages, MCP servers, skills,
and context files alongside the supplied extension. A provider or model Pi does
not know ends the process at once with exit status 1 and its reason on stderr,
such as `Error: Unknown provider "nope". Use --list-models to see available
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
command or input handler can consume it (`"handled"`) without adding a user
message or starting a run.

In Pi 1.8.0, a steer waits until the current assistant response and its batch of
tool calls finish, before the next model request. The `queued` response is not
delivery; `message_start` with `role: "user"` marks that boundary.

In Pi 1.10.0, `set_steering_mode` saves a global setting. A `turn_end` extension
handler awaiting `ctx.ui.input` kept the step open: a `prompt` sent during the
dialog received `disposition: "queued"`. Answering the dialog produced
`turn_end`, `message_start(user)`, then `message_start(assistant)` before
`agent_settled`.

In Pi 1.10.0 RPC tests, a steer sent during automatic threshold compaction or
automatic overflow compaction after a successful over-budget response returned
`disposition: "queued"` and was delivered once after compaction. During a manual
`compact` RPC, the same request returned `success: false` and was not queued.

A run emits `agent_start`, then per assistant turn a `message_start` and
`message_end` for each message. Each run begins with a `role: "system"` message,
which is not an input. Pi delivers each queued steer as a `role: "user"`
message, oldest first, one per assistant turn in one-at-a-time steering mode.
`message_update` carries `text_delta` and `thinking_delta` events. Pi 1.5.2
brackets each reasoning block with `thinking_start` and `thinking_end`.
`tool_execution_start` precedes the call's approval, and `tool_execution_end`
carries its `result.content` text and image blocks and `isError`. A nested
call's events carry `parentToolCallId`, and its `toolCallId` is its parent's, a
slash, and a number. The last assistant `message_end` carries `stopReason`
(`stop`, `toolUse`, `error`, or `aborted`) and an `errorMessage` for an error.
`agent_settled` ends the run, with `aborted` set when an abort ended it.

## Context commands

Pi 1.8.0 does not treat a plain `/name` as a skill invocation. Its native
`/skill:name` expands a skill body and appends arguments, without substituting
`$ARGUMENTS`. `--skill DIR` also skips a bare `SKILL.md`, and a skill in that
directory can lose a name collision to the user's `~/.agents/skills`.

Pi's `new_session` RPC switches to a new conversation; its response reports
whether the switch was cancelled. `get_state` reports the new session file and
the model and thinking level. The `compact` RPC compacts the current
conversation, taking optional `customInstructions` without starting a new
session.

## Provider requests

An extension's `before_provider_request` handler can change the request payload
before Pi sends it, such as appending a message, without saving the change in
Pi's conversation. It runs only between model requests, so it cannot interrupt a
long inference or tool call (Pi 1.8.0).

## Approval dialogs

An extension's `tool_call` handler that awaits `ctx.ui.input(title,
placeholder)` reaches the RPC client, after the call's `tool_execution_start`,
as:

```json
{"type":"extension_ui_request","id":"…","method":"input","title":"<title>","placeholder":"<placeholder>"}
```

The client answers `{"type":"extension_ui_response","id":"…","value":"…"}`, or
`{"type":"extension_ui_response","id":"…","cancelled":true}`, which the handler
receives as `undefined`. Passed `{signal: ctx.signal}`, the dialog also resolves
as `undefined` when the run is aborted, and none opens once it has been. A
handler that returns `{block: true, reason}` makes the call's
`tool_execution_end` an error whose text is the reason, and the run goes on.
Fire-and-forget requests such as `setStatus` and `notify` expect no answer.

## Status entries and the event bus

In Pi 1.10.0, `ctx.ui.setStatus(key, text)` reaches the RPC client as
`{"type":"extension_ui_request","id":"…","method":"setStatus","statusKey":"<key>","statusText":"<text>"}`,
without `statusText` when the entry is cleared. `pi.events` is one bus shared by
every extension of the process: a handler registered with `pi.events.on(name)`
receives each `pi.events.emit(name, data)`, without a context.

`@specode/pi-subscription-usage` 2.0.0 emits `subscription-usage/status/v1` in
RPC mode at session start, after each run, and every five minutes, with `status:
"ready"` and `windows`, each with `usedPercent`, and with `windowMinutes` and
`resetsAt`, in seconds since the epoch, when known; or with `status:
"unavailable"` on a model change, a failed query, and shutdown.

## Tools

`pi.registerTool` takes `parameters` as plain JSON Schema. Pi validates a call's
arguments against it before `tool_call`. A `tool_call` handler that changes
`event.input` in place changes what the tool runs with, unvalidated. Across
extensions, the first registration of a tool name wins, silently, and extensions
passed with `-e` load before the user's.

Pi 1.10.0's file tools strip a leading `@` and convert `file://` URLs to local
paths. For example, `@file:///work/%2Eenv` resolves to `/work/.env`.

## Interrupt

`abort` alone takes the first queued steer into the aborted turn and leaves the
rest in Pi's queue for the next run. `clear_queue` and then `abort` drops them
all. `abort` answers after `agent_settled` with `aborted: true`. With an
approval dialog still awaiting a response, `abort` can remain pending. When one
assistant message makes several tool calls, a later call can open a dialog even
after the client has written `abort`.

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
