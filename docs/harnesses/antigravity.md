---
covers: >-
  Google Antigravity CLI's (`agy`) ACP and headless interfaces as observed:
  their launch flags, records, and behavior, each with the version it was
  observed in.
does_not_belong:
  - >-
    Advice to the program driving agy.
  - >-
    Behavior that was not observed.
  - >-
    Behavior stated without the version it was observed in.
---

# Google Antigravity CLI

The agy 1.5.31 probes ran on macOS over stdio in December 2026, each with a fresh project, configuration
and data directory. Signed-in runs used a personal subscription and Gemini 4
Hydrogen Low. They kept the login `HOME` and redirected `.gemini` to the
temporary home; the rest used a temporary `HOME`. Unmarked observations are
from 1.5.30 in scratch directories. Each stdio MCP server named `probe`
offered one tool: `fruit` returns `plum`, `shell` starts a command and returns
at once, or `ask` replies after a set delay.

## Launch

`agy acp` ran several sessions in one process and several prompts per session.
Closing stdin while idle ended the process with exit 0. With stdin still open,
SIGTERM and SIGINT each ended an idle process after `initialize` with exit 0
and no further output (1.5.31).

### Flags

- `--agent <name>` selects a [custom agent](#custom-agents).
- `--add-dir <dir>` adds a workspace root. It accepted a nonexistent directory
  and `session/new` succeeded.
- `--dangerously-skip-permissions` auto-approves permission requests.
- `--include-default-customizations=false` left `available_commands_update`
  unchanged.
- `--gemini-dir <path> --app-data-dir probe-state` put config in `<path>/config`
  and data in `<path>/probe-state`. [Headless](#headless) accepted `--gemini_dir`
  but rejected `--gemini-dir` (1.5.31).
- ACP rejected `--settings` and `--mode` (see [Errors and exit](#errors-and-exit)).

### Environment

- `HOME` set the base for `.gemini/config/` and `.gemini/antigravity-cli/`.
  Setting `XDG_CONFIG_HOME`, `ANTIGRAVITY_GEMINI_DIR`, `ANTIGRAVITY_APP_DATA_DIR`
  and `ANTIGRAVITY_CONFIG_REL_DIR` together did not move either directory in
  the ACP startup probe (1.5.31).
- `TMPDIR` affected which writes ran [without permission](#permissions).
- An unreachable `HTTPS_PROXY` changed which models ACP offered at
  [startup](#errors-and-exit) (1.5.31).
- `agy models` created `updater/update.lock` and `last_check.timestamp` under
  the data directory by default. With `AGY_CLI_DISABLE_AUTO_UPDATE=true` it
  created neither file. Both runs were signed out (1.5.31).

## Wire protocol

`agy acp` exchanges JSON-RPC 2.0 on stdin and stdout, one object per LF.
Responses echo the request `id`. Framing probes (1.5.31):

- A malformed line and a blank line drew no response. An `initialize` object
  split before its LF drew no response until the LF arrived.
- Two unknown methods in one write drew separate `-32601` errors echoing the
  string ID `"first"` and the number `3`.
- A `session/set_model` reply was 37 bytes; a `session/new` reply was 3,522
  bytes, both including LF. Stderr was empty in those exchanges;
  [flag errors](#errors-and-exit) went to stderr.

### Records

`session/update` notifications carry `params.sessionId` and
`params.update.sessionUpdate`, not a request ID. Requests from `agy` carry
an ID for the client's answer.

| Record | Described in |
| --- | --- |
| `initialize` | [Startup](#startup) |
| `session/new`, `session/resume`, `session/load`, `session/fork`, `session/close`, replayed `user_message_chunk` | [Conversations](#conversations) |
| `session/set_model`, `session/set_config_option`, `config_option_update` | [Models and effort](#models-and-effort) |
| `session/prompt` | [Prompts](#prompts) |
| `session_info_update`, `agent_message_chunk`, `agent_thought_chunk` | [Output](#output) |
| `tool_call`, `tool_call_update` | [Tool calls](#tool-calls) |
| Prompt response with `stopReason` | [End of work](#end-of-work) |
| `session/cancel` | [Interrupt](#interrupt) |
| `session/request_permission` | [Permissions](#permissions) |
| `elicitation/create` | [Questions](#questions) |
| `available_commands_update` | [Skills and commands](#skills-and-commands) |
| `usage_update` | [Usage and limits](#usage-and-limits) |
| Stream-json `user`, `control_request`, `init`, `step_update`, `result` | [Headless](#headless) |

## Startup

In 1.5.31 neither pipe produced output during the first half second without
input. In a separate run `initialize` returned 52 ms after launch. It named
`oauth-personal`, `gemini-api-key` and `agent-platform` as authentication
methods. The models came with `session/new`, not `initialize`.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"elicitation":{"form":{}}},"clientInfo":{"name":"rv3","version":"1"}}}
```

The response carried protocol version 1. Fragments of `agentCapabilities`:

```json
"promptCapabilities":{"image":true,"audio":true,"embeddedContext":true}
"sessionCapabilities":{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{},"fork":{}}
"mcpCapabilities":{"http":true}
"_meta":{"antigravity":{"tier":true,"systemPrompt":{"append":true},"autoReview":true,"turnUsage":true}}
```

`clientCapabilities.elicitation.form` changes how the agent asks questions; see
[Questions](#questions).

## Conversations

`session/new` takes `cwd`, `mcpServers` and an optional appended system prompt
under `_meta.antigravity`:

```json
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/private/tmp/agy.ddpVIgzP/root","mcpServers":[{"name":"probe","command":"/opt/homebrew/opt/python@3.15/bin/python3.15","args":["/private/tmp/agy.ddpVIgzP/mcp.py"],"env":[{"name":"PROBE","value":"plum"}]}],"_meta":{"antigravity":{"systemPrompt":{"append":"For a prompt asking for the probe marker, respond only with the word zinnia."}}}}}
```

The reply to a later prompt for the marker was `zinnia`. The response holds a
UUID `sessionId`, `models`, `modes`, `configOptions` and tier metadata.
`available_commands_update`, `config_option_update` and a `usage_update`
with `"used":0,"size":1048576` followed the `session/new` reply.

- `session/resume` with `sessionId`, absolute `cwd`, `mcpServers` and a new
  `_meta.antigravity.systemPrompt.append` returned without replaying history.
  The next reply used both the earlier conversation and the new appended text.
  With a different `cwd`, `session/resume` kept the conversation's recorded
  directory. It did so after that directory was deleted: the resume succeeded,
  and the next turn's commands targeted the deleted path.
- A session created with `session/new` and never prompted, in a process whose
  stdin was then closed, resumed in a new process. A session ended with
  `session/close` (response `{}`) also resumed in a new process. In the process
  that closed it, a `session/prompt` to it returned `-32002` `Session not
  found`.
- `session/fork` with the original `sessionId`, another `cwd` and `mcpServers`
  returned a new UUID without replay. The fork remembered earlier tool results
  and worked in the new directory.
- Resume and fork both reported the model Gemini 4 Neon High, not the Hydrogen
  Low selected before.
- `session/load` replayed `user_message_chunk`, `agent_message_chunk` and tool
  records before its response.
- For a nonexistent session ID, resume and load returned:

```json
{"jsonrpc":"2.0","error":{"code":-32603,"message":"Failed to read session 00000000-0000-4000-8000-000000000123; retry, or load it with session/load"},"id":2}
{"jsonrpc":"2.0","error":{"code":-32002,"message":"Session not found: 00000000-0000-4000-8000-000000000123"},"id":2}
```

### Storage

In 1.5.31 the default data directory was `~/.gemini/antigravity-cli/`. With
`.gemini` redirected to a scratch directory, one exchange left these files
under `antigravity-cli/`, where `<id>` is the ACP `sessionId`:

| Path | Observed contents or files |
| --- | --- |
| `conversation_summaries.db` | SQLite `conversation_summaries` row with `conversation_id = <id>` |
| `conversations/<id>.db` | SQLite `trajectory_meta.cascade_id = <id>` and two `steps` rows |
| `brain/<id>/.system_generated/logs/` | `transcript.jsonl`, `transcript_full.jsonl` and chunks of each |
| `annotations/<id>.pbtxt` | File named for the same session |

A new process using that directory replayed the prompt and `plum` before
answering `session/load` (1.5.31).

## Models and effort

`agy models` printed `Fetching available models...`, then a model ID and name
per line, separated by a tab, such as `gemini-4-hydrogen-low` and
`Gemini 4 Hydrogen (Low)`.

`models.availableModels` lists full IDs such as `gemini-4-hydrogen-low`;
`session/set_model` with one returns `{}`. In 1.5.31, `config_option_update`
then reported the selected family and thinking level.

`configOptions` separates the model family (`model`) from its `thought_level`
choices; Hydrogen offered `low`, `medium`, `high`, `xhigh`.

```json
{"jsonrpc":"2.0","id":3,"method":"session/set_config_option","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","configId":"model","value":"gemini-4-hydrogen"}}
{"jsonrpc":"2.0","id":4,"method":"session/set_config_option","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","configId":"thought_level","value":"low"}}
```

Each response carries the new `configOptions`. Setting `model` reset
`thought_level`: Hydrogen came back at `high`. An unoffered value fails:

```json
{"jsonrpc":"2.0","error":{"code":-32602,"message":"Thinking level \"bogus\" is not offered for model \"Gemini 4 Hydrogen\""},"id":5}
```

Orchestrator models have no thinking level. `agy models` lists them bare, such
as `gemini-pro-orchestrator-argon` named `Orchestrator (Argon)`, and the `model`
option offers the same ID. Selecting one returns `configOptions` without a
`thought_level` entry, and setting `thought_level` then fails with `-32602`
`Thinking level "high" is not offered for model "Orchestrator (Carbon)"`.
Selecting a model with levels brings `thought_level` back at that model's
default. `agy usage --json` names the model in its group as listed, with the
parenthesis: `Orchestrator (Argon)`.

## Prompts

```json
{"jsonrpc":"2.0","id":6,"method":"session/prompt","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","prompt":[{"type":"text","text":"What is the probe marker? Answer in one word. No tools."}]}}
```

No record echoed or acknowledged the user's prompt during a live turn.

In `agy` 1.6.0, a single `session/prompt` with two distinct text blocks
produced one response using both blocks, followed by one `end_turn`.

An image block next to the text was read correctly for each of PNG, JPEG, GIF
and WebP (64×64 solid colors). Fragment, data shortened:

```json
"prompt":[{"type":"text","text":"What single color fills this image? One word. No tools."},{"type":"image","mimeType":"image/webp","data":"UklGRlwAAABXRUJQVlA4IFAA…"}]
```

A `session/prompt` for an unknown or closed session returned `-32002`
`Session not found: <id>` on that request's ID. While a permission or question
request was pending, a second prompt failed on its own request ID and the
running prompt continued:

```json
{"jsonrpc":"2.0","error":{"code":-32603,"message":"Can't add this prompt to session e6feba44-0069-42d7-9897-59ae6ad4e907: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again"},"id":5}
```

While the model was producing output, it accepted a second prompt. In two runs:

1. The running prompt's request returned at once with `end_turn` and no `usage`.
2. The same turn answered the first prompt and the second.
3. The second request returned `end_turn` with usage for both.

First response:

```json
{"jsonrpc":"2.0","result":{"stopReason":"end_turn"},"id":110}
```

## Output

Output after command and usage updates:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","update":{"sessionUpdate":"session_info_update","title":"Probe Marker Definition"}}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"zinnia"},"messageId":"step-1"}}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","update":{"sessionUpdate":"usage_update","used":12075,"size":1048576,"_meta":{"antigravity":{"turnUsage":{"inputTokens":12016,"outputTokens":59,"cachedReadTokens":0,"cachedWriteTokens":0,"thoughtTokens":55,"totalTokens":12075}}}}}}
{"jsonrpc":"2.0","result":{"stopReason":"end_turn","usage":{"inputTokens":12016,"outputTokens":59,"cachedReadTokens":0,"cachedWriteTokens":0,"thoughtTokens":55,"totalTokens":12075}},"id":6}
```

- The response carries no reply text. Chunks with the same `messageId` continue
  one message.
- Reasoning text arrives as `agent_thought_chunk`, but rarely: one record in
  about 75 ACP prompts. At `thought_level` `high` a turn reported
  `thoughtTokens` 175 and emitted only `config_option_update`,
  `available_commands_update`, `agent_message_chunk` and `usage_update`. The one
  thought record, at `low`:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"86657ed6-3b0a-45a6-9d3c-e37c4d2d4469","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Requested protocol relies on an external server tool absent from the current environment declarations. Re-evaluating available execution options to locate the required functionality or an alternative routing path.\n\n"},"messageId":"step-1"}}}
```

- A custom agent that failed to start reported the failure as an
  `agent_message_chunk` followed by `end_turn` (see
  [Custom agents](#custom-agents)).

## Tool calls

`tool_call` introduces a `toolCallId`. `tool_call_update` carries the same ID
through completion or failure. After [approval](#permissions), the
`call_mcp_tool` result appeared as both `rawOutput` and text in `content`:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1598716192801238783","name":"call_mcp_tool","args":{"Arguments":{},"ServerName":"probe","ToolName":"fruit"},"status":"completed","kind":"execute","title":"MCP Tool fruit","rawInput":{"Arguments":{},"ServerName":"probe","ToolName":"fruit"},"rawOutput":"plum","content":[{"type":"content","content":{"type":"text","text":"plum"}}]}}}
```

### Built-in tools

The default agent's [headless](#headless) `init.tools` listed these 60 names
(1.5.31), in column order. The `read_file` and `write_file` calls observed
in [ACP permissions](#permissions) on 1.5.30 are absent here.

| 1–20 | 21–40 | 41–60 |
| --- | --- | --- |
| `ask_custom_permission` | `capture_browser_console_logs` | `multi_replace_file_content` |
| `ask_permission` | `capture_browser_screenshot` | `notebook_edit` |
| `ask_question` | `click_browser_pixel` | `notebook_execution` |
| `browser_click_element` | `command_status` | `open_browser_url` |
| `browser_drag_pixel_to_pixel` | `define_subagent` | `read_browser_page` |
| `browser_get_dom` | `delete_knowledge` | `read_resource` |
| `browser_get_network_request` | `execute_browser_javascript` | `read_url_content` |
| `browser_input` | `find_by_name` | `replace_file_content` |
| `browser_list_network_requests` | `finish` | `run_command` |
| `browser_mouse_down` | `generate_image` | `run_workflow` |
| `browser_mouse_up` | `grep_search` | `schedule` |
| `browser_move_mouse` | `invoke_subagent` | `search_marketplace` |
| `browser_press_key` | `list_browser_pages` | `search_web` |
| `browser_refresh_page` | `list_dir` | `sed_file` |
| `browser_resize_window` | `list_permissions` | `send_command_input` |
| `browser_scroll` | `list_plugin_accounts` | `send_message` |
| `browser_scroll_dom` | `list_resources` | `view_file` |
| `browser_select_option` | `manage_inbox` | `wait` |
| `browser_subagent` | `manage_subagents` | `wait_5_seconds` |
| `call_mcp_tool` | `manage_task` | `write_to_file` |

## End of work

The [prompt response](#output) for request 6 carried `stopReason: "end_turn"`
and usage after the last `usage_update`. No separate idle notification followed
in the [background probes](#background-work-and-schedules). Background commands
and schedules kept the prompt open. With a [second prompt](#prompts) during
output, the first `end_turn` came before the answer.

## Interrupt

`session/cancel` is a notification, with no `id` and no response. During
streamed text (1.5.31):

1. The first `agent_message_chunk` contained `1\n2\n` of a requested count to
   1,000. The client sent `session/cancel`.
2. A `usage_update` and the prompt response with `stopReason: "cancelled"`
   and usage followed, with no more numbers.
3. The next prompt in the same session got `plum`, `usage_update` and `end_turn`.

During a pending file write the client sent, in order:

```json
{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"7db77b10-c146-48e3-a6a0-0c4e8cc45a05"}}
{"jsonrpc":"2.0","id":"1","result":{"outcome":{"outcome":"cancelled"}}}
```

The write failed, the file was absent, and the prompt returned:

```json
{"jsonrpc":"2.0","result":{"stopReason":"cancelled","usage":{"inputTokens":13169,"outputTokens":151,"cachedReadTokens":0,"cachedWriteTokens":0,"thoughtTokens":105,"totalTokens":13320}},"id":4}
```

The next prompt in the session succeeded. Cancelling after the MCP server had
received a call (its reply delayed six seconds) gave `failed` and `cancelled`
before the server replied. The server received no `notifications/cancelled`.
With a [question](#questions) pending, cancellation ended the prompt before
the client answered.

## Permissions

The native and MCP calls that asked for approval in the main session produced:

1. `tool_call` with `in_progress`.
2. `tool_call_update` with `pending`.
3. `session/request_permission`:

```json
{"jsonrpc":"2.0","method":"session/request_permission","params":{"sessionId":"9bc8145b-a0f9-4e31-8942-5763fa75ca9a","toolCall":{"sessionUpdate":"tool_call","toolCallId":"call_1598716192801238783","name":"call_mcp_tool","args":{"Arguments":{},"ServerName":"probe","ToolName":"fruit"},"status":"pending","kind":"execute","title":"MCP Tool fruit","rawInput":{"Arguments":{},"ServerName":"probe","ToolName":"fruit"}},"options":[{"optionId":"allow","name":"Allow","kind":"allow_once"},{"optionId":"deny","name":"Deny","kind":"reject_once"}]},"id":"1"}
```

The answer uses the request ID:

```json
{"jsonrpc":"2.0","id":"1","result":{"outcome":{"outcome":"selected","optionId":"allow"}}}
```

- Requests for `call_mcp_tool`, `run_command` and `write_file` all offered
  exactly these two options. `write_file` (`kind` `edit`) carried a `diff`
  content item.
- `read_file` (`rawInput` key `Path`) asked nothing inside a
  workspace root, including one added with `--add-dir`. Reading outside all
  roots raised `session/request_permission`. `write_file` (`Content`,
  `Overwrite`, `Path`) and `edit_file` (`Path`, `Replacement`, `Target`) asked
  permission for workspace files. `search_web` (`query`) did not ask.
- `write_file` to a path under the directory `TMPDIR` names completed without a
  permission request, with `TMPDIR` the macOS default under `/var/folders` and
  with `TMPDIR=/tmp/`. The same call under `/tmp` with the default `TMPDIR`
  asked. With `TMPDIR` set to a fresh directory, `agy` wrote inside it
  without asking, asked before writing under `/tmp`, and left nothing else in
  the fresh directory.
- The answer is an option selection or `cancelled`. An allow that also carried
  `updatedInput`, `rawInput` and `_meta.updatedInput` with a changed argument
  was accepted; the MCP server received the model's original argument.
- Selecting `deny` ended the call `failed` with an `agy` denial message.
- MCP calls arrive as `call_mcp_tool` with `ServerName`, `ToolName` and
  `Arguments`, and every call observed asked permission. The MCP server's
  `tools/call` `_meta` carries the conversation ID, which equals the ACP
  `sessionId`, but not the ACP `toolCallId`. Fragment (home path shortened):

```json
"_meta":{"antigravity.google/artifacts_dir":"~/.gemini/antigravity-cli/brain/86ffb199-7000-4f7e-8a52-038ed140219f","antigravity.google/conversation_id":"86ffb199-7000-4f7e-8a52-038ed140219f","antigravity.google/root_conversation_id":"86ffb199-7000-4f7e-8a52-038ed140219f","progressToken":"a2db92c1-26c1-40db-93cc-401dc4348a63:4"}
```

A permission request has no observed time limit. Held unanswered, with no record
from `agy` meanwhile, then allowed:

- `write_file`, held 240 seconds, wrote the file and the turn ended normally.
- `call_mcp_tool`, held 240 and 600 seconds, sent the MCP `tools/call` only
  after the allow (none arrived while the request was pending); the server
  replied at once and the call completed.

The ACP modes offered are `default`, `accept-edits`, `auto` and `plan`.

## Questions

The native question tool is `ask_question`. Input fragment:

```json
"rawInput":{"questions":[{"is_multi_select":false,"options":["Red","Blue"],"question":"Which color do you prefer?"}]}
```

With `clientCapabilities.elicitation.form`, the agent asks the client:

```json
{"jsonrpc":"2.0","method":"elicitation/create","params":{"sessionId":"7b4f9e2c-1915-49e0-ac72-d7e2df4c6da0","toolCallId":"call_13742635243373643021","mode":"form","message":"The agent has a question.","requestedSchema":{"type":"object","properties":{"q1":{"type":"string","title":"Which color do you prefer?","oneOf":[{"const":"1","title":"Red"},{"const":"2","title":"Blue"}]},"q1_other":{"type":"string","title":"Other","description":"Optional free-form answer to: Which color do you prefer?"}}}},"id":"1"}
```

- `toolCallId` matches the `ask_question` tool call. The tool call is `pending`
  while the request is open.
- Accepting completed the tool call and the model answered with the choice:

```json
{"jsonrpc":"2.0","id":"1","result":{"action":"accept","content":{"q1":"2","q1_other":"blue"}}}
```

- Requests held unanswered for 240 and 600 seconds, with no record from `agy`
  meanwhile, then accepted, completed the same way.
- `{"action":"decline"}` completed the tool call; asked to repeat the tool's
  result, the model replied `A1: User Skipped`.
- `session/cancel` while the request was open failed the tool call and returned
  the prompt `cancelled` before the client answered the request. The later
  `{"action":"cancel"}` answer drew no reply.

With `clientCapabilities: {}`, the tool call stayed `pending`, the question
arrived as text, and the prompt returned `end_turn`:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"d0e53e3a-8d95-4599-871d-f82fbbe06e8f","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"\nWhich color do you prefer?\n- [1] Red\n- [2] Blue\n"}}}}
```

## Background work and schedules

A `run_command` call with `WaitMsBeforeAsync` runs in the background. The model
wrote its reply, but the prompt stayed open until the command ended. Input
fragment:

```json
"rawInput":{"CommandLine":"sleep 30; echo done > bg.txt","WaitMsBeforeAsync":500,"toolSummary":"Background sleep and write"}
```

| Time  | Record                                                                                           |
| ----- | ------------------------------------------------------------------------------------------------ |
| +2.6s | `tool_call` `run_command` `in_progress`, permission request, allow                               |
| +4.5s | `agent_message_chunk` `started`                                                                  |
| +33s  | `tool_call_update` `completed`, `rawOutput.output` `Duration: 30s\nCommand exited with code 0.…` |
| +34s  | `agent_message_chunk` `The background task finished with exit code 0.`, then `end_turn`          |

A one-time `schedule` call behaved the same way. The prompt stayed open while
the timer ran, and its instruction ran in the same turn. Input fragment:

```json
"rawInput":{"DurationSeconds":60,"Prompt":"reply only with the word kumquat."}
```

| Time  | Record                                                       |
| ----- | ------------------------------------------------------------ |
| +1.4s | `tool_call` `schedule` `in_progress` (no permission request) |
| +2.3s | `agent_message_chunk` `scheduled`                            |
| +61s  | `tool_call_update` `schedule` `completed`, no `rawOutput`    |
| +63s  | `agent_message_chunk` `kumquat`, then `end_turn`             |

A recurring schedule kept its prompt open until cancellation, running its
instruction in the same turn at each fire. Input fragment:

```json
"rawInput":{"CronExpression":"* * * * *","Prompt":"reply only with the word tick"}
```

1. The model replied `scheduled`, then `tick` at +48s and +108s with no
   `tool_call_update`.
2. `session/cancel` at +150s completed the `schedule` tool call and returned
   the prompt `cancelled`.
3. No record arrived in the next 75 seconds, which spanned the next fire time.

After the one-time turns, `manage_task` with `{"Action":"list"}` completed and
the model reported no background tasks running. No update arrived in the 110
seconds that followed, and closing stdin ended the process in 0.2 seconds.

## Subagents

The default agent delegated `printf plum` with `invoke_subagent` (1.5.31).
All ACP updates and the permission request carried the parent's `sessionId`.
The child had its own UUID in `conversations/<child>.db` and
`brain/<parent>/.system_generated/subagents/<child>.json`.

| Order | Record |
| --- | --- |
| 1 | `invoke_subagent` with `Prompt`, `Role` and `TypeName: "self"` went from `in_progress` to `completed` without asking permission or returning `rawOutput`. |
| 2 | The parent emitted `Waiting for the subagent to complete the task.` |
| 3 | The child's `run_command` appeared as `tool_call` already `pending`. Its `toolCallId` was `<child>:call_13362023795883235025`. |
| 4 | `session/request_permission` repeated that ID and offered `allow` and `deny`. The client chose `allow`. |
| 5 | `tool_call_update` went to `in_progress`, then `completed` with exit code 0 and output `plum`. |
| 6 | `agent_message_chunk` carried `\n\nplum`, followed by `usage_update` and the parent's `end_turn`. |

In 1.5.30 the [custom agent](#custom-agents) `narrow` made no tool call when
asked to call `invoke_subagent`.

## MCP servers

Stdio servers given in `session/new`, `session/resume` or `session/fork`
received `initialize`, `notifications/initialized`,
`notifications/roots/list_changed`, `server/discover`, `tools/list` and
`tools/call`, with the supplied environment. The probe answered
`server/discover` with `-32601` and `agy` continued. Calls reach the model
through `call_mcp_tool` (see [Permissions](#permissions)). `initialize`
advertised elicitation:

```json
{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"clientInfo":{"name":"antigravity-client","version":"v1.0.0"},"protocolVersion":"2025-11-25","capabilities":{"elicitation":{"form":{},"url":{}},"roots":{"listChanged":true}}}}
```

- `agy` writes each tool's schema to
  `~/.gemini/antigravity-cli/mcp/<server>/<tool>.json` when a session starts the
  server. The directory is shared by every process: a `session/new` whose
  `probe` server offered only `fruit` replaced `mcp/probe/ask.json` with
  `fruit.json` while two other processes had sessions whose `probe` server
  offered `ask`. Before calling a tool the model read its file with `read_file`,
  without a permission request.
- A tool call that returned at once while a process it started kept running
  (`sleep 30; echo …`) ended the turn normally 2.7 seconds after the call
  completed. No record arrived in the 45 seconds that followed, during which the
  process finished.
- A server in an added root's `.agents/mcp_config.json` was started and sent
  `server/discover`, `initialize` and `tools/list`, but in ACP sessions the
  model reported its tool unavailable and made no call, with and without a
  custom agent and with a 15-second wait before the prompt.

**Tool call timeout.**

A tool call times out after 180 seconds. A tool that replied after 150 seconds
completed: the call stayed `in_progress` with no other record, then completed
with the reply, and the model used it. Tools set to reply after 300 and 900
seconds failed at 180 seconds; the model reported the error and the prompt
returned `end_turn`. `agy` sent the server no `notifications/cancelled` at the
timeout. Fragment of the failed `tool_call_update`:

```json
"rawOutput":"MCP tool call to server \"probe\" timed out after 3m0s: context deadline exceeded"
```

None of these lifted the limit for a server given over ACP; each 240-second call
failed at 180 seconds:

- `notifications/progress` with the call's `progressToken` every 20 seconds.
- `"timeoutSeconds":-1` in the `mcpServers` entry of `session/new`, accepted
  without error.
- `"_meta":{"antigravity":{"timeoutSeconds":-1}}` in that entry, accepted
  without error.

## Instructions and customization

### Instruction files

Headless and ACP runs at Gemini 4 Hydrogen Low under `/tmp`
with a custom agent whose `tools` was `[]` reported the same markers from these
files:

- `AGENTS.md`, `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, and
  `.agents/rules/*.md` with `trigger: always_on` in the frontmatter, in each
  directory from the repository root down to the workspace. The root was the
  nearest ancestor with a `.git` file or directory. Outside a repository only
  the workspace contributed files.
- `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, and always-on rules in
  `~/.gemini/config/rules/`.
- An added workspace root's `AGENTS.md`.

Neither run reported markers from `CLAUDE.md`, `AGENTS.override.md`, a
workspace's `.gemini/GEMINI.md`, a subdirectory's `AGENTS.md`, files above the
repository root, or rules without frontmatter or with `trigger: model_decision`.

### Skills and commands

`available_commands_update` listed `goal`, `compact`, `schedule`, `browser`,
`plan`, `grill-me`, `teamwork`, `learn`, `boost`, `run-workflow`, `swarm`,
built-in guide skills, the user's personal skills and skills under each
workspace root's `.agents/skills/`. A text prompt `/probe-skill` led to `read_file`
of `.agents/skills/probe-skill/SKILL.md` and the skill's marker.

In an added root, `agy` listed skills in `available_commands_update` only
with real directories. It skipped a symlinked `.agents/skills/` and a symlinked
skill directory.

A text prompt `/compact` after one short exchange returned `end_turn` with the
reply `Compacted.` and no other record. `usage_update.used` went 5,928 before,
6,021 after, and 6,110 after the next turn, which still recalled the earlier
exchange.

### Custom agents

`--agent <name>` selects an agent file from a workspace root's
`.agents/agents/<name>.md`, including a root added with `--add-dir`:

```md
---
name: narrow
description: Scratch test agent for local tools.
mainAgent: true
subagent: false
tools:
  - read_file
---

If asked for your test color reply teal.
```

With this agent, in both ACP and headless runs:

- The agent's instructions applied (`teal`).
- Asked to run a command, schedule a timer or call `invoke_subagent`, the model
  called no tool and replied that it had none; with
  `--dangerously-skip-permissions` no command ran. It named its tools as
  `read_file` and `manage_task`.
- `/teamwork` and `/goal` (asking for a shell command) produced no tool call and
  no file. `/schedule` was absent from `available_commands_update` and produced
  no schedule.
- Calls to the session's MCP server still worked, with a permission request.

An agent whose `tools` listed `read_file`, `write_file`, `edit_file`,
`ask_question`, `grep_search`, `find_by_name`, `list_dir`, `search_web` and
`read_url_content` named its tools as `read_file`, `write_file`, `edit_file`,
`ask_question`, `search_web` and `manage_task`. Its `ask_question` reached the
client as `elicitation/create`, its `write_file` asked permission and wrote the
file, and it had no command tool.

In ACP, a custom agent with only `read_file`, `write_file`,
`edit_file` and `search_web` in `tools` did not advertise `boost`, `swarm`,
`teamwork`, `run-workflow` or `browser` in `available_commands_update`. The
default agent advertised all five.

Each of the five slash commands was sent as `session/prompt` text asking it to
run `date -u > <marker>` in a shell. Five more prompts asked in plain language
for a boost, swarm, team, dynamic workflow or subagent to do the same work. Each
had its own session at Gemini 4 Hydrogen Low and a stdio `probe` MCP server with
only `fruit`. All ten returned `end_turn` with usage; none emitted a tool call
or permission request or created a marker. No extra session appeared in ACP or
as a conversation ID under `conversations/` or `brain/` in agy's state
directory. None needed cancellation.

The `/swarm` reply included the fragment “I do not have a shell command
execution tool or a `/swarm` delegation tool available in this environment”. Its
prompt response:

```json
{"jsonrpc":"2.0","result":{"stopReason":"end_turn","usage":{"inputTokens":6244,"outputTokens":264,"cachedReadTokens":0,"cachedWriteTokens":0,"thoughtTokens":180,"totalTokens":6508}},"id":15}
```

A separate control with the same allowlist returned the custom agent's word
`cypress` and the MCP tool's `plum`. `call_mcp_tool` went `in_progress`,
`pending`, then `in_progress` and `completed` after the client selected `allow`.

A session keeps the agent it was created with. Each case below was a session
created unprompted in one process and resumed in another:

| Created with      | Resumed with      | Result                                              |
| ----------------- | ----------------- | --------------------------------------------------- |
| `--agent wide` | no `--agent`      | Agent's instructions applied; no command tool.      |
| no `--agent`      | `--agent wide` | No agent instructions; `run_command` asked and ran. |

A `session/fork` of a session created with `--agent wide`, in a process
without `--agent`, also kept the agent's instructions and had no command tool.

An agent file with no body after the frontmatter ran. Its `tools` listed
`read_file`, `write_file`, `edit_file` and `search_web`; the agent named those
four tools and `manage_task`.

An agent with `tools: []` also ran. Naming `call_mcp_tool` in `tools` failed at
the first prompt:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"45c6227b-8591-4cfb-b88d-e18d84a570bb","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"\n⚠ failed to construct executor: failed to resolve components: unknown component: tool \"call_mcp_tool\" not found in registry\n"},"messageId":"step-1"}}}
{"jsonrpc":"2.0","result":{"stopReason":"end_turn"},"id":4}
```

## Usage and limits

- `usage_update.used` and `.size` give the context in use and the window. In one
  MCP turn `used` was 12,298 while the response's `usage.totalTokens` was
  24,557, which counts every model call in the turn.
- Headless `result.usage` accumulates across the process's turns.
- `agy usage --json` returned `status: SUCCESS` with two groups
  in `command.data.groups[]`, each with `name`, `description` and `buckets`. The
  Gemini group's description was `Models within this group: Gemini 4 Neon,
  Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator
  (Carbon), Orchestrator (Argon)`. Its `gemini-weekly` (`weekly`) and
  `gemini-5h` (`5h`) buckets each carried `remaining_fraction` and `reset_time`.
  Both full buckets of the second group omitted `reset_time`. Fragments:

```json
{"id":"gemini-5h","name":"Five Hour Limit Remaining","description":"You have used some of your 5-hour limit, it will fully refresh in 4 hours, 55 minutes.","window":"5h","remaining_fraction":0.9770091772079468,"reset_time":"2026-12-13T19:26:20Z"}
{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1}
```

## Errors and exit

`agy acp` printed usage and exited 1 for each of these flags:

```
Error: flags provided but not defined: -settings
Error: flags provided but not defined: -mode
```

Startup and pipe probes (1.5.31):

| Case | Output and exit |
| --- | --- |
| `agy acp --mode plan` | Usage and the `-mode` error on stderr, empty stdout, exit 1. |
| No login, ACP | `initialize` succeeded. `session/new` returned `-32000` `Authentication required` with or without `initialize`. Empty stderr; exit 0 on stdin EOF. |
| Signed in, `HTTPS_PROXY` pointed at a closed loopback port | `session/new` succeeded without `models`. `session/set_model` returned `-32602` `Unknown model ID: gemini-4-hydrogen-low`. Empty stderr; exit 0 on stdin EOF. |
| Client closed the stdout reader before sending `initialize` | Process still running two seconds later. Empty stderr; exit 0 on stdin EOF. |
| No login, headless stream-json | `result` on stdout with `status: "ERROR"`, `authentication failed or timed out` and zero turns. Login instructions and error on stderr; exit 1. |
| Headless `--app_data_dir` with an absolute path | `Failed to start: must not be absolute:` and the path on stderr, empty stdout, exit 1. |

## Other modes

### Headless

`agy` without `-p`, with both stream-json flags, runs one turn per stdin line:

```sh
agy --input-format stream-json --output-format stream-json \
  --model gemini-4-hydrogen-low --effort low
```

```json
{"event":"user","message":{"content":"Reply only with oat. No tools."}}
{"event":"user","message":{"content":"Repeat the word. No tools."}}
{"event":"control_request","request":{"subtype":"interrupt"}}
```

Selected stdout:

```json
{"event":"step_update","step_update":{"conversation_id":"98e2ff1f-6015-43a9-a437-11a784085c90","step_index":0,"state":"DONE","step_type":"user_input"}}
{"event":"step_update","step_update":{"conversation_id":"98e2ff1f-6015-43a9-a437-11a784085c90","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"oat"}}
{"event":"result","result":{"conversation_id":"98e2ff1f-6015-43a9-a437-11a784085c90","status":"SUCCESS","response":"oat\n","duration_seconds":2.7955870000000003,"num_turns":2,"usage":{"input_tokens":14471,"output_tokens":39,"thinking_tokens":35,"cache_read_tokens":10277,"total_tokens":14510}}}
{"event":"result","result":{"conversation_id":"98e2ff1f-6015-43a9-a437-11a784085c90","status":"ERROR","response":"oat\n","error":"stream input message event \"control_request\" is not supported yet","duration_seconds":2.7955870000000003,"num_turns":2,"usage":{"input_tokens":14471,"output_tokens":39,"thinking_tokens":35,"cache_read_tokens":10277,"total_tokens":14510},"finished_reason":"error"}}
```

- The `init` record names the conversation, model, directory, tools and
  permission mode. It listed the same 60 tools, including `run_command`,
  `invoke_subagent`, `schedule` and `manage_task`, with `--agent narrow`,
  with an agent whose `tools` is empty, and with `--mode plan`. Its
  `permission_mode` was `request-review`, or `always-proceed` with
  `--dangerously-skip-permissions`; `--mode plan` left it `request-review`.
- The control request ended the process with exit 2 after both results.
- `-p` with `--conversation <id>` resumed that conversation for one turn and
  exited 0.
- A tool step appears as `step_type` `tool` with `tool_info.name` and
  `tool_info.parameters`, then `DONE` with `output` or `ERROR` with `error`.

**`--settings`.**

`--settings` takes a JSON object of `settings.json` keys for one run. It rejects
keys it does not know, before any turn:

```
Error: --settings: unknown setting "mcpServers"
Error: --settings: unknown setting "systemPrompt"
```

A deny rule blocked a command even with `--dangerously-skip-permissions`.
Command fragment (prompt shortened):

```sh
agy -p 'Use your command tool to run exactly: printf pea > denied.txt . …' \
  --dangerously-skip-permissions --settings '{"permissions":{"deny":["command(*)"]}}' \
  --model gemini-4-hydrogen-low --effort low --output-format stream-json
```

```json
{"event":"step_update","step_update":{"conversation_id":"ea8e1dc2-8e9a-430b-bc4c-27c97197f587","step_index":2,"state":"ERROR","step_type":"tool","tool_name":"run_command","duration_seconds":0.359392,"tool_info":{"name":"run_command","parameters":{"CommandLine":"printf pea > denied.txt"},"error":{"type":"TOOL_ERROR","message":"permission check failed for unsandboxed \"printf pea > denied.txt\": Permission denied for unsandboxed(printf pea > denied.txt). Matches user-configured deny rule."}}}}
```

The file was absent; the same prompt without the rule created it. Deny rules
`schedule(*)`, `invoke_subagent(*)` and `subagent(*)` were accepted without
error.
