---
covers: >-
  Pi's RPC mode as observed: its launch flags, commands, records, and
  behavior, each with the version it was observed in.
does_not_belong:
  - >-
    Advice to the program driving Pi.
  - >-
    Behavior that was not observed.
  - >-
    Behavior stated without the version it was observed in.
---

# Pi

The Pi 1.10.0 probes ran on macOS over stdio against a loopback test provider. Each used a temporary home,
`PI_CODING_AGENT_DIR` and project. A probe establishes that an order can occur,
not that other orders are impossible.

## Launch

### Flags

```sh
pi --mode rpc --no-extensions --no-mcp --no-skills --no-prompt-templates \
  --tools read,bash,edit,write --session <data>/pi/sessions/<session>.jsonl
```

Pi used the launch directory for the system prompt and `bash`. One process
served one active conversation at a time and could switch conversations.
Even with `--no-session`, a follow-up sent to the same PID carried the earlier
conversation in its provider request.

| Input while idle or after one text delta | Process status in both cases |
| --- | --- |
| Close stdin | Exit 0 |
| SIGTERM | Exit 143 |
| SIGINT | Terminated by signal 2 (Python return code −2, no normal exit code) |

In all three mid-answer cases the text delta was the last record. None
produced the settlement or acknowledgment seen with [RPC abort](#interrupt).

### Environment

The temporary `models.json` defined an `openai-completions` provider named
`loopback`, a dummy key, a loopback `/v1` base URL and model `fixture`.
`settings.json` made these the defaults and disabled retries and cache warming.

| Variable | Observation |
| --- | --- |
| `HOME` | Without `PI_CODING_AGENT_DIR`, Pi found the model and reported a session path under `$HOME/.pi/agent`. |
| `PI_CODING_AGENT_DIR` | Pi read the two files there and used its `sessions` subdirectory. |
| `PI_CODING_AGENT_SESSION_DIR` | Pi placed the session file directly in this directory. `--session-dir` overrode it. |
| `PI_OFFLINE=1` | Pi still sent requests to the loopback provider. |
| `PROBE_KEY` | With `apiKey` set to `$PROBE_KEY`, the provider received the variable's dummy value as a bearer token. The bare name `PROBE_KEY` did not give that value. |

The model's `bash` command also saw `AI_AGENT=pi`, `PI_CODING_AGENT=true`,
`PI_PROVIDER`, `PI_MODEL`, `PI_REASONING_LEVEL`, `PI_SESSION_ID` and, in a
saved session, `PI_SESSION_FILE`.

## Wire protocol

Each direction is UTF-8 JSON, one object per LF. Commands carry string IDs
chosen by the client. Responses echo `id` and `command`; session events carry
no command ID. Separate commands:

```jsonl
{"id":"inspect","type":"get_state"}
{"id":"ask-1","type":"prompt","message":"Read sample.txt."}
{"id":"stop-1","type":"abort"}
```

Pi also accepted CRLF input. A malformed line yielded a failed `response`
with `command: "parse"` and no ID; the next command worked. Startup warnings
and errors went to stderr. On stdout, `agent_start` occupied 22 bytes and an
`agent_end` with the expanded tool list occupied 11,954 bytes, excluding LF.

### Records

| RPC stdout type | Contents |
| --- | --- |
| `response` | [Command result](#wire-protocol), including a separate [abort reply](#interrupt) |
| `session_info_changed` | [Session name](#conversations) |
| `thinking_level_changed` | [Effective level](#models-and-effort) |
| `queue_update` | [Pending prompts](#prompts) |
| `agent_start`, `turn_start`, `message_start`, `message_update`, `message_end` | [Message stream](#output) |
| `tool_execution_start`, `tool_execution_update`, `tool_execution_end` | [Tool activity](#tool-calls) |
| `turn_end`, `agent_end`, `agent_settled` | [Turn, run and settlement](#end-of-work) |
| `auto_retry_start`, `entry_appended`, `auto_retry_end` | [Retry and context edit](#end-of-work); `entry_appended` also reports [custom messages](#extensions-over-rpc) |
| `extension_ui_request` | [Extension status and input](#extensions-over-rpc) |
| `compaction_start`, `compaction_end` | [Compaction before or after an answer](#interrupt) |

## Startup

There was no handshake. Pi emitted nothing and made no provider request in
one second without input. A `prompt` worked as the first command. In three
other launches, a `get_state` sent immediately got the first stdout record
180–184 ms after process launch, without a provider request.

`get_state` returned success with `data.model.provider`, `data.model.id`,
`data.thinkingLevel`, session ID, streaming and compaction flags, queue modes
and message counts. [Available models](#models-and-effort) and
[commands](#skills-and-commands) came from separate requests.

## Conversations

On a fresh launch, `get_state` returned a new UUID in `data.sessionId`, even
with `--no-session`. One PID handled all these commands:

| Command | Observed effect |
| --- | --- |
| `set_session_name` with `name` | `session_info_changed` preceded the reply. `get_state` exposed `sessionName`. |
| `get_fork_messages` | Returned user texts `one` and `two`, each with an `entryId`. |
| `fork` with the second `entryId` | Returned text `two` and `cancelled: false`. The new session kept the exchange for `one`, not `two`. Its header's `parentSession` named the source file. |
| `new_session` | New ID and file path; `get_messages` returned an empty array of messages. |
| `switch_session` with `sessionPath` | Restored the original ID, file and name. |
| `clone` | New ID and path, same name and both original exchanges. |

Closing stdin ended the process without deleting the saved conversation.

After an aborted MCP call and settlement, SIGTERM ended Pi in about 11 ms. A new
process with the same `--session` file sent its first provider request about
230 ms after launch, carrying the aborted prompt and call (5 of 5). With a new
process for each of 15 finished turns, ended by closing stdin or by SIGTERM,
each exited within 17 ms and every request carried all the earlier answers.

A fresh process was ready in 200 ms with an empty history, 210 ms with 5 MB
sent per request and 200 ms with 2,400 tool calls. The longest gap between
turns was 225 ms. Each new request began with the previous request's content,
including thinking, except when Pi compacted the conversation. The probe did
not measure cache hits. In a separate probe, the last answer was already on
disk at the end of all 3,065 uninterrupted turns checked.

### Storage

At startup Pi moved session files directly inside `PI_CODING_AGENT_DIR` into
`sessions/--<cwd>--/`. `--session` with the old path then started a new, empty
conversation.

`get_state` omitted `sessionFile` with `--no-session`. Otherwise it gave an
absolute path before the file existed. After the exchanges the file was
JSONL under `sessions/--private-tmp-…-project--/` in the agent directory,
named with a timestamp and session ID. Its version 3 `session` header held
`id`, `timestamp` and `cwd`. Subsequent entries had `id` and `parentId`;
`get_entries` returned entries and a `leafId`.

| New process | Result |
| --- | --- |
| `--session ID` in the original directory | Same ID, name and history. |
| `--session /absolute/file.jsonl` in another directory | Same session; `bash` ran in the stored directory. |
| `--session ID` in another directory | Pi asked on stderr whether to fork. With a `get_state` line on stdin it printed `Aborted.` and exited 0 without an RPC reply. |
| `--session /absolute/file.jsonl` after deleting the stored directory | Diagnostic on stderr naming the missing directory, file and current directory; exit 1. |
| `--session /absolute/new.jsonl` naming a file that does not exist (1.10.0) | New ID; `get_state` reported that path as `sessionFile` with `messageCount: 0`; the file did not exist yet. |
| `--fork /absolute/file.jsonl` in another directory, both before and after deletion | New ID and file with the earlier history and name. `bash` ran in the new directory. |

## Models and effort

`pi --list-models loopback` printed provider, model, context, maximum output,
thinking and image support. `get_available_models` returned `data.models`
with both model definitions, including the API, URL, input types, costs and
token limits.

| Selection | Result |
| --- | --- |
| `--provider loopback --model reflect --thinking low` | `get_state` reported `reflect` and `low`. `get_available_thinking_levels` listed `off`, `minimal`, `low`, `medium`, `high`. |
| `set_thinking_level` with `level: "high"` | `thinking_level_changed` preceded the success reply. The request carried `reasoning_effort: "high"`. |
| Same command with `xhigh`, then `bogus` | Both succeeded. The effective level stayed `high` for `xhigh`, then changed to `off` for `bogus`. |
| `set_model` with `provider: "loopback"`, `modelId: "absent"` | `success: false`, `Model not found: loopback/absent`. The model stayed `reflect`. |
| Same command with `modelId: "fixture"` | Returned the model definition. Only `off` was available; the next provider request used `fixture`. |

`--thinking bogus` warned on stderr and started with `fixture` at `off`.
Unknown model IDs at launch behaved differently [with and without a provider](#errors-and-exit).

Further 1.10.0 probes:

- Started with `--no-session`, `get_state` reported `fixture` at `off`.
  `get_available_models` listed each model's `provider`, `id`, `name` and
  `reasoning`. After `set_model`, `get_available_thinking_levels` listed `off`
  for `fixture` and `off`, `minimal`, `low`, `medium`, `high` for `reflect`.
  `set_model` left `settings.json` unchanged.
- `get_available_thinking_levels` returns `getSupportedThinkingLevels(model)`
  from pi-ai, which reads only the model's `reasoning` and `thinkingLevelMap`:
  `off` alone without reasoning; otherwise each of `off`, `minimal`, `low`,
  `medium`, `high`, `xhigh`, `max` not mapped to `null`, with `xhigh` and
  `max` only when mapped. `get_available_models` included both fields; with
  the built-in catalog, 319 of 477 models had a `thinkingLevelMap`.
- After `set_model` to `reflect`, the level was `off`. Pi's RPC mode hands each
  input line to `void handleInputLine(line)` without awaiting the previous one,
  so a `set_thinking_level` written right after `set_model` can run before the
  model changes.
- During a run held on a tool call, `set_model` and `set_thinking_level`
  succeeded, `thinking_level_changed` followed, and the run's next provider
  request carried the new model and `reasoning_effort: "low"`.
- An extension called `pi.setModel(ctx.modelRegistry.find(provider, id))` and
  then `pi.setThinkingLevel(level)` in a `turn_end` handler. Pi awaited the
  handler and the run's next provider request carried both changes.
- Between runs, the host awaited `set_model`, then `set_thinking_level`. The
  next request carried both choices in 210 of 210 trials.
- A resumed `--session` restored the model and level its conversation last
  used. `--provider` and `--model` given on resume overrode them. A new session
  started on `reflect` with `--thinking xhigh` ran at `high`.
- `--thinking` given on resume also overrode the saved level. With
  `--model plain`, which has no reasoning, `--thinking high` was reported as
  `off`. A model whose ID has a slash, `team/deep`, was accepted with
  `--provider local` and reported with that `id`.

## Prompts

An idle `prompt` with a string `message` and no `streamingBehavior` returned
`data.disposition: "started"`, usually before the first answer fragment.
The user `message_start` followed it and carried the submitted content.
With `images` containing an object with `type: "image"`, `mimeType: "image/png"`
and base64 `data`, that content was a text block and an image block. The
provider received text and an `image_url` with a PNG data URL. Pi also took an
empty `message` with an image, and the provider got the image.

With a text response held open after its first delta:

1. A plain second prompt failed with `Agent is already processing.` and a
   request to specify `streamingBehavior`.
2. Two more `prompt` commands set `streamingBehavior` to `"followUp"` and
   then `"steer"`. Each produced `queue_update` before the reply `queued`.
   `get_state` showed `isStreaming: true` and `pendingMessageCount: 2`.
3. After the answer, the steering message reached the provider first, then
   the follow-up. Each had its own turn with a queue update and user message.
   All three turns shared one `agent_start` and one `agent_settled`.

With Pi idle:

| Command | Observed |
| --- | --- |
| `prompt` with `streamingBehavior: "steer"` | Reply `started` before `agent_start`, then the user message and a run as for a plain prompt. |
| `steer` with `message` | `queue_update` with the text in `steering`, then the reply `queued`. No provider request in two seconds. The next plain `prompt` replied `started`; its run had its user message, `queue_update` with nothing pending, then the steer's user message. Both reached the provider in one request. |

A steer sent during automatic threshold or overflow compaction queued and
ran once afterward. During manual `compact`, the same request failed without
queuing. `set_steering_mode` saved a global setting. When an extension awaited
an input dialog in `turn_end`, the step stayed open and prompts queued.

## Output

The provider streamed a `read` call; the next request contained the fixture
file's contents. It then streamed two answer fragments.

One user submission asking for a `read` produced two Pi turns. Adjacent
records are grouped below.

1. `response` for `prompt` (`started`), `agent_start`, `turn_start`.
2. `message_start` and `message_end` for system, then for user.
3. Assistant `message_start`, `message_update` events (`toolcall_start`,
   `toolcall_delta`, `toolcall_end`), `message_end` with `stopReason: "toolUse"`.
4. `tool_execution_start` for `call_1234` (`read`), `tool_execution_end` with
   text in `result.content` and `isError: false`, `toolResult` message start
   and end, `turn_end`.
5. `turn_start`, assistant `message_start`, updates (`text_start`, two
   `text_delta`, `text_end`), `message_end` with `stopReason: "stop"`.
6. `turn_end`, `agent_end`, `agent_settled` with `aborted: false`.

Within an assistant message, `assistantMessageEvent.contentIndex` numbers
blocks. `text_delta` and `thinking_delta` carried fragments. `text_end` and
`thinking_end` closed the blocks; text started before thinking ended in the
reasoning probe. `message_end.message` held the complete message. The final
answer was in its text content; `get_last_assistant_text` also returned it
as `data.text`.

The provider split an emoji across two deltas. The wire bytes were valid ASCII,
with each half an escaped UTF-16 surrogate in its own JSON string, so neither
delta decodes as a Rust string by itself. `text_end` contained the whole emoji.

## Tool calls

`toolcall_delta` carries an argument fragment. On `toolcall_end`,
`assistantMessageEvent.toolCall` held `name`, `arguments` and an `id`
matching `toolCallId` on the execution records.
`tool_execution_update` carried partial `bash` output in `partialResult`.
`tool_execution_end` carried the final `result.content` and `isError`.

| Three parallel calls | Order |
| --- | --- |
| `tool_execution_start` | Slow `bash` (`call_1`), fast `bash` (`call_2`), missing-file `read` (`call_3`) |
| `tool_execution_end` | `call_3` (`ENOENT`), `call_2`, `call_1` |
| `toolResult` messages and results in the next provider request | `call_1`, `call_2`, `call_3` |

The next turn reused `call_1` and `call_2` for writes. A `write` missing
`content` had start and end events but failed validation and made no file.
Both failures had `isError: true`; only the missing-file read had `durationMs`.
Pi sent both errors back to the provider and continued.

In a separate macOS probe with 300 parallel calls from Pi 1.10.0, the HTTP
server (Bun 1.5.0) received some requests twice. It rejected the duplicates.
The repeat was not traced to Pi or to the transport; 24 further runs logging
arrival ports did not reproduce it.

The `toolResult` message repeats the result. `turn_end` and `agent_end` repeat
calls, results or whole messages already sent, and can be much larger than
the records they repeat.

### Built-in tools

With no tool flags or configured servers, the provider saw `read`, `bash`,
`edit` and `write`, the same four as in [Launch](#launch). An explicit
`--tools` list also exposed `grep`, `find`, `ls`, `powershell`, `codemode`
and `tool_search`.

## End of work

`turn_end` closed one turn. `agent_end` closed a run, not necessarily the
work: [compaction](#interrupt) or a retry could precede `agent_settled`.
After the queued turns settled, `get_state` reported `isStreaming: false`,
`isCompacting: false` and no pending messages.

With `set_auto_retry` enabled, one retry configured and no provider-level
retries, Pi produced these sequences:

1. HTTP 429: assistant error, `turn_end`, `agent_end`, `auto_retry_start`
   (`attempt: 1`, `maxAttempts: 1`, `delayMs: 100`), `entry_appended` with a
   `context_edit`, then another `agent_start` for the same prompt.
2. Successful retry: assistant `stop`, `auto_retry_end` with `success: true`,
   `turn_end`, `agent_end`, `agent_settled`.
3. In a separate prompt, two HTTP 503s exhausted the retry. The second
   `agent_end` preceded `auto_retry_end` with `success: false` and `finalError`,
   then `agent_settled`. Both outcomes settled with `aborted: false`.

**Repeated runs with extension tools.** Three processes ran 380 prompts each,
346 of the 1,140 interrupted. The probe counted work as over after both the
`prompt` reply and `agent_settled`. In 183 cases that preceded the `abort`
reply. No text or call appeared outside a run, and no uninterrupted run ended
before its answer. The probe used no steers and at most two parallel calls.

The scripted provider reused `call_0`. The extension and the RPC reader each
counted `turn_start` events, including across aborts. Their counts agreed.
Pairing the step number with the tool call ID matched all 1,169 requests to
the correct run. None arrived during a later run. The extension waited for the
server's answer even after an abort: in 120 of 120 trials with the server
suspended, Pi had not settled 150 ms after the abort, then settled when the
server resumed. [Pi's own MCP client behaved differently](#interrupt).

## Interrupt

`abort` had its own `response` with the command ID and `success: true`.
It arrived after `agent_settled` with `aborted: true`.

| Interrupted | Observed order |
| --- | --- |
| Text output | `message_end` aborted, `agent_settled` aborted, then the `abort` response. |
| An incomplete `read` call | `toolcall_end` with `argumentsError` and arguments `{}`, then an aborted message. No execution records. |
| Running `bash` after it wrote a start marker | `tool_execution_end` with prior output, `Command aborted` and `isError: true`; `toolResult`; `turn_end`; a new turn with an aborted assistant message; `agent_end`, settlement, reply. |
| A `followUp` queued during text | The active answer stopped. After the abort reply `pendingMessageCount` was still 1. The next fresh prompt ran first, then the queued prompt. |
| A steer queued during text | The answer stopped and Pi settled aborted without a user message for the steer. The next prompt's run had its user message, `queue_update` with nothing pending, then the steer's user message; both reached the provider. |
| A steer queued during a running `bash` | After the aborted `toolResult` and `turn_end`, a new turn had `queue_update` with nothing pending, the steer's user message and an aborted assistant message, then settlement and the reply. The next prompt's provider request included the steer. |
| `compaction_start` before the `prompt` reply | `compaction_end` reported aborted. Pi then replied `started` to the prompt, settled aborted and answered the abort. |
| `compaction_start` after a complete `stop` answer and `agent_end` | The answer stayed complete; `compaction_end` and `agent_settled` reported aborted. |

After the `bash` interruption, the next prompt in the same process ran to
`stop` and settled with `aborted: false`.

`clear_queue` emitted `queue_update` with nothing pending, then a reply whose
`data` listed the removed `steering` and `followUp` texts. Sent before `abort`
in either steer case above, it left no user message for the steer in the
aborted run or the next one. For a steer queued during text, `clear_queue`
after settlement also removed it from the next prompt's request.

**An abort can overtake its prompt.** With `abort` sent 0–14 ms after `prompt`,
4 of 60 aborts got `success: true` before the prompt's reply. Pi then replied
`started` and ran the prompt as if never aborted. Its MCP call reached the server
and stayed live for about 150 ms, until the probe's next abort. Sent after the
`started` reply, `abort` stopped the run in 150 of 150 tries.

**Pi's own MCP client can deliver a call after settlement.** With an MCP call
waiting on its server, `abort` gave an error `tool_execution_end` (`MCP request
aborted`), `agent_settled` aborted and the reply, without waiting for the
server. Pi sent the server `notifications/cancelled`; over HTTP it once arrived
after the next prompt had been sent. The server was then stopped with SIGSTOP
before a call. Pi was aborted and settled, then took the next prompt and issued
its call. When the server resumed, it received the first run's `tools/call`, its
cancellation, then the second run's `tools/call`, over stdio and HTTP alike. In
120 aborts sent within 3 ms of a call, with the server running, no call arrived
late.

**Steers queued by an extension.** The extension used Pi's queue through
`pi.sendUserMessage(text, { deliverAs: "steer" })`. The host offered one or
two steers per run. In the aborted runs it sent `abort` 0–3 ms after handing
them to the extension, then a new prompt as soon as the run was over.
Pi could read `clear_queue` before the extension queued the steer. The
`turn_end` handler had returned by `agent_settled`.

| When the host sent `clear_queue` | Aborted runs | Steers taken by the next run |
| --- | --- | --- |
| Never | 222 | 134 |
| Just before `abort` | 666 | 110 |
| After `agent_settled`, awaiting the reply | 667 | 0 (419 removed) |

At random stop times the leak occurred in 2 of 30 trials. [Entries returned by
`turn_end`](#extensions-over-rpc) did not pass through this queue.

## Permissions

With default tools and no project resources, Pi executed the two `bash`
commands, attempted the `read` and wrote `written` to a project file without
another line on stdin. There was no permission request to answer, deny,
leave pending or interrupt.

## Questions

Neither [provider tool list](#built-in-tools) included a tool to ask the
user a question. No question, answer, decline or cancel record appeared.

## Background work and schedules

The `bash` tool ran a subshell with `&` and redirected descriptors. The
shell reported `launched`; Pi returned that output and settled while the
child was waiting for a file. After the client created the file, the child
wrote a completion marker. There was no new event or turn, and `get_state`
showed no pending messages before or after the marker. Neither tool list
included a timer or recurring-job tool.

## Subagents

Neither [provider tool list](#built-in-tools) included a tool for starting
an agent. There were no child-agent messages or child permission requests.

## MCP servers

In a Pi 1.10.0 startup probe, an extension called `pi.registerMcpServer`
with `exposure: "direct"` for a stdio server with 18 tools. With
`--tools 'mcp__<server>__*'` scoped to that server, `pi.getActiveTools()`
returned exactly the 18 prefixed names. Adding `--no-extensions` left no
active tools. The probe did not send a prompt or execute a tool.

`pi mcp` printed usage. `pi mcp add probe -- python3` followed by the server
script and log paths wrote `command` and `args` under `mcpServers.probe` in
the agent directory's `mcp.json`.
`pi mcp list` reported one connected tool, `echo`, with `codemode` exposure.
With extensions and MCP enabled, the provider saw `codemode` and a system
prompt naming the `mcp__probe` namespace, not an `echo` tool declaration.

With `exposure: "direct"` and `timeout: 1` on that server:

1. The stdio server received JSON-RPC `initialize` with protocol `2025-11-25`,
   `capabilities.roots: {}` and client name `pi` with the installed version.
   After its reply came `notifications/initialized` and `tools/list`.
2. The provider called `mcp__probe__echo`. The server saw this line:

   ```jsonl
   {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"echo","arguments":{"text":"test"},"_meta":{"progressToken":3}}}
   ```

3. `tool_execution_end` carried `echo test` and `result.details` naming the
   server and tool. The next provider request contained that text.
4. The server left call 4 unanswered. It received `notifications/cancelled`
   with `requestId: 4` and reason `Request timed out`. Pi reported `isError: true`
   and sent `MCP request timed out after 1000ms` back to the provider.

Pi connected to its MCP servers in the background. A prompt waited for them
for at most 10 seconds, then ran without their tools. Pi's MCP client also
gave up on a `tools/call` that its HTTP server had not answered after 300
seconds.

## Instructions and customization

### Extensions over RPC

`ctx.ui.setStatus(key, text)` emitted an `extension_ui_request` with
`method: "setStatus"`, `statusKey` and `statusText`. Clearing the entry
omitted `statusText`. Extensions in the same process shared `pi.events`.

Pi awaited an extension's `async` default function before `session_start` and
before it answered `get_state`. Tools that function registered with
`pi.registerTool` were in `pi.getActiveTools()` at `session_start` and in the
first provider request. If it threw, Pi wrote the reason to stderr and exited 1.
A tool's `execute` that waited 400 seconds on `node:http` was not cut off.

An extension's `tool_call` handler ran before each MCP call. A field it added to
`event.input` reached the MCP server in `arguments`, but not `tool_execution_start`
or the provider's next request.

**Entries from `turn_end`.** Pi awaited the handler before its next step and
before settling after a last answer. The handler could await `ctx.ui.input`
and return `{ entries, continue: true }`, where each entry was a
`{ type: "custom_message", customType, content, display, details }` object.
The returned list replaced `event.entries`, which included earlier handlers'
entries.

- After a tool call or a final answer, with or without an immediate abort
  (40 trials each), Pi saved the entry in all 160 trials. RPC reported
  `entry_appended` with `details`, not `message_start`. In all 80 uninterrupted
  trials the same run continued and settled once. Each entry reached the next
  request as a separate `user` message.
- In a separate probe, an entry returned after a tool batch reached the model
  in the same run in all 131 uninterrupted trials. After an abort 0–3 ms later,
  the entry preceded the new prompt in 146 of 146 trials in the same process
  and 53 of 53 with a restart. Each was saved and none appeared twice.

**Interrupted answers (Chat Completions).** Pi saved an unfinished answer
with `stopReason: "aborted"` but left it out of later requests. Whether the
process continued or restarted, the next request kept only the prompt when
interrupted during text, unfinished thinking, or text after finished thinking.
An interrupt in the step after a completed call left both call and result
(five trials per case). An abort during tool execution left that step's
complete `toolUse` answer intact.

Pi still ran `turn_end` with `outcome: "aborted"` and the partial answer in
`event.message`. A handler returned a `custom_message` quoting the text and
thinking. With aborts 60–180 ms after the prompt, all 180 trials saved the
entry and the next request contained the partial answer once, before the new
prompt, even for unfinished thinking. This covered the three interrupted
answer cases, 30 trials each with and without a restart, not failed answers
or other provider APIs.

### Instruction files

From a project subdirectory, the system prompt contained `AGENTS.md` files
in this order, with both `--approve` and `--no-approve`:

1. Agent directory.
2. Project root, which also had a `CLAUDE.md` whose contents did not appear.
3. Current subdirectory.

### Skills and commands

With `--approve` and `.pi` in the working directory, `get_commands` included
these additions with source, path and description:

| File under `.pi` | Result of sending the command as `prompt.message` |
| --- | --- |
| `skills/probe-skill/SKILL.md` | The system prompt listed the skill name, description and location, not its body. `/skill:probe-skill argument` put the body and argument in the user message. |
| `prompts/template.md` | `/template argument` reached the provider as `template body argument`. |
| `extensions/probe.ts` | The extension added a marker to the system prompt. Its `/probe` command returned `handled` without starting a turn or contacting the provider. |

With `--no-approve`, or with those files only in the parent project's `.pi`,
`get_commands` listed only the built-in extensions' `llama` and `mcp`
commands. With the [launch flags](#launch) it returned an empty list.

## Usage and limits

In the parallel-call probe the provider reported 100 prompt tokens (30 cached)
and 20 completion tokens per turn. `message_update.usage` started at zero.
Later updates and the assistant's `message_end.message.usage` reported 70
input, 30 cache read, zero cache write, 20 output and 120 total.
At the fixture rates `cost.total` was 0.00025 with `totalFromProvider: false`.

After three turns, `get_session_stats` counted one user message, three
assistant messages, five calls and five results. `tokens.total` was 360 and
`cost` was 0.00075. `contextUsage` was **120** tokens out of a `contextWindow`
of 60,000 (`percent: 0.2`), not the session total. `get_commands` listed no
quota command. The simulated rate limit surfaced as an HTTP 429
[error](#errors-and-exit) or [retry](#end-of-work).

**Subscriptions (1.10.0).** Pi told nothing of a subscription's limits, and
neither did the headers or events of an `openai` answer. The providers did:

- `GET https://opencode.ai/zen/go/v1/usage` with the `opencode-go` key gave
  `usage.rolling`, `usage.weekly` and `usage.monthly`, each with `percent` and an
  ISO 8601 `resetsAt`.
- `GET https://chatgpt.com/backend-api/wham/usage` gave
  `rate_limit.primary_window` and `secondary_window`, each null or with
  `used_percent`, `limit_window_seconds` and `reset_at` in Unix seconds. It
  answered an `openai-codex` login, but an `openai` login of the same account
  with 401 `rejected_by_access_enforcement`.

`ModelRuntime.create({ authPath })`, which `@earendil-works/pi-coding-agent`
exports to extensions, reads the logins of another Pi's `auth.json`. Its
`getAuth` renewed one that had run out and saved it there, leaving the others.

## Errors and exit

| Condition | Observed result |
| --- | --- |
| Unknown `--model` without `--provider` | Model-not-found error on stderr, no RPC reply, exit 1. |
| Unknown `--model` with `--provider loopback` | Warning on stderr, successful `get_state` with the custom ID, exit 0 on EOF. |
| No credentials or model config | Warning on stderr; `get_state` succeeded with provider and ID both `unknown`. `get_available_models` returned an empty array. |
| Missing credentials, including an unset variable referenced by `apiKey` | `prompt` failed with `No API key found for the selected model.` No turn or provider request; exit 0 on EOF. |
| Provider HTTP 401, 429 or 503, retries off | One successful `started` reply, then assistant `stopReason: "error"` and `errorMessage` with status and provider text. Pi settled with `aborted: false`. A later prompt worked; exit 0 on EOF. |

[Closing stdin or sending a signal](#launch) during a stream ended the
process without a final message.

## Other modes

### JSON

With `--mode json` and a prompt argument, stdout began with a version 3
`session` record, then the agent, turn, message and tool events through
`agent_settled`, without RPC replies. Both a successful answer and a provider
401 exited 0. The 401 appeared in the assistant error message.

### Print

With `-p` and the same prompt, the provider saw the `bash` result but stdout
contained only `part final` and a newline. Exit was 0. A provider 401 gave
an error on stderr, empty stdout and exit 1.
