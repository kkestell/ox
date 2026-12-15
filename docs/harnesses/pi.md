# Driving Pi from Ur

Pi 1.10.0. This is the contract for the Pi adapter in [Milestone 2](../roadmap-2.md),
not the interface other [harnesses](README.md) must implement. Sources are the
installed Pi distribution (`docs/cli.md`, `rpc.md`, `rpc-commands.md`, `json.md`,
`message-types.md`, `security.md` and `settings.md` under `docs/`), Ox's Pi
adapter and the local RPC checks below.

## Starting Pi

Run in the chosen directory, without a shell:

```sh
pi --mode rpc --no-session --no-extensions --no-mcp \
  --no-skills --no-prompt-templates --tools read,bash,edit,write
```

The process keeps context between prompts. `--no-session` disables the Pi
history file, not conversation memory. These flags keep user logins, model
settings, ordinary project trust decisions and context files such as
`AGENTS.md`. They exclude providers supplied by extensions. `--tools` alone
doesn't exclude MCP. The four tools run as the user, without an approval
step or a sandbox. `--approve` concerns loading project resources and is not
a switch for tool approval.

Use the model Pi reports, not a guessed default. Without a configured default
Pi may pick a different available provider under launchd than in Terminal.
A shell-only key may be absent. Show the actual provider, model and thinking
level before the first Send. Don't persist the whole model object. A model
selection isn't proof that a request will authenticate. Idle Pi processes can
still warm eligible provider caches according to the user's `cacheWarming`
setting. This can incur usage; don't turn it into conversation activity.

## Commands

Each direction is UTF-8 JSON, one object per LF. Accept CRLF. Stderr is not
protocol data. Commands have string IDs chosen by the adapter. Responses echo
`id` and `command`; session events generally have no command ID. These are
examples of separate commands, not a batch:

```jsonl
{"id":"inspect","type":"get_state"}
{"id":"ask-1","type":"prompt","message":"Read sample.txt."}
{"id":"stop-1","type":"abort"}
```

- `get_state`: require success and `data.model.provider` and `data.model.id`.
  Record `data.thinkingLevel` when supplied. A missing model, refusal, or one
  minute without a startup reply fails the start. Start the wait after writing
  the command. Don't prepare an upgrade during startup.
- `prompt`: omit `streamingBehavior`. A `success: false` response carries an
  error. A successful `data.disposition` of `started` means Pi accepted work.
  The user `message_start` marks uptake. Never insert a second prompt.
  `handled` need not start a run: report that no message was added. `queued`
  is outside this launch contract; don't guess which prompt an event belongs to.
- `abort`: see below. An RPC ID routes the response. It does not make a second
  submission safe. Keep pending replies and interrupt intent in memory.

## One read and one answer

Observed with the real CLI, a local provider and a temporary file. Some
adjacent records are grouped. One user submission produced two Pi turns.

```text
response prompt started
agent_start
  turn_start
    message_start/end system
    message_start/end user
    message_start assistant
    message_update toolcall_start, toolcall_delta, toolcall_end
    message_end assistant stopReason=toolUse
    tool_execution_start call_1234 read
    tool_execution_end call_1234 result.content=[text] isError=false
    message_start/end toolResult
  turn_end
  turn_start
    message_start assistant
    message_update text_start, text_delta, text_delta, text_end
    message_end assistant stopReason=stop
  turn_end
agent_end
agent_settled aborted=false
```

- Ignore system messages. Within an assistant message, map each
  `assistantMessageEvent.contentIndex` to its own transcript item. Append
  `text_delta` and visible `thinking_delta`. Reconcile `text_end`, `thinking_end`
  and the authoritative `message_end.message` with the existing items. Publish
  corrections only when content differs. Never expose `thinkingSignature`.
- A provider split an emoji across JSON strings in two deltas. The wire bytes
  were valid ASCII but each escaped UTF-16 surrogate alone failed Rust string
  decoding. Buffer the pair or defer that fragment until the complete block.
  Don't weaken ID validation or fail the conversation for a display fragment.
- A `toolcall_delta` is not a complete argument object. Match the call's `id`
  to `toolCallId` within **one Pi turn**, not the whole submission. A later
  turn can reuse an ID; allocate a new Ur item. Parallel calls can finish in
  either order.
- `tool_execution_start` precedes validation. Even a truncated `write` that
  Pi refuses to run can have both start and end events. On `tool_execution_end`,
  absent `durationMs` means the tool didn't run; zero means it did. For an
  attempted call, `isError` distinguishes failure from success. No end event
  and no evidence of rejection means the outcome is unknown on process loss.
  See Pi's `docs/json.md` and `pi-agent-core/dist/agent-loop.js`.
- Show final `result.content` text and a marker for non-text content. No live
  tool output yet. `toolResult`, `turn_end` and `agent_end` can repeat calls,
  results or whole messages. Don't add them again. Summaries can dwarf the
  constituent records. Scan incrementally, skipping redundant bodies without
  applying the client line limit or mistaking result text for a record type.
- `agent_end` can be followed by retry or compaction. Wait for `agent_settled`.
  Track the last assistant outcome, including `errorMessage`, truncation and
  abort. A failed attempt followed by a successful retry isn't a failed turn.
  Preserve visible earlier output; don't create empty assistant entries.

## Interruption

The local Pi checks produced these orderings. Guard them in the adapter tests:

| Observation | Consequence |
| --- | --- |
| During text: `message_end` aborted, `agent_settled` aborted, then the `abort` response. | Retain partial text. Don't admit another prompt until both work and control have finished. |
| During an incomplete `read`: `toolcall_end` with `argumentsError` and `{}`, then an aborted message. No execution records. | Show the call as not run, not a completed read or an active spinner. |
| Compaction started before the `prompt` reply. An abort stopped compaction, then Pi replied `started`, settled aborted and answered the abort. | Track both replies. Waiting for prompt acceptance before interrupting compaction defeats the interrupt. |
| A complete `stop` answer was followed by compaction and `agent_settled` aborted after an interrupt. | Keep the completed answer; it was the subsequent work that stopped. |

If interruption is requested before evidence of a run, remember it. Send the
abort when pre-prompt compaction or a started run establishes a target. A
refusal with no run clears the intent. A refused interrupt doesn't establish
that work stopped. Don't let a late response act on the next submission.
See Pi's `dist/core/agent-session.js`, `_startRun`, `_prepareRun` and `abort`.

## Planned upgrade

Pi's `prompt` reply usually says `started` before the first answer fragment.
Once it has arrived, Ur can hand over a stream or a running tool without
waiting for `agent_settled`. Decline preparation while a command reply or an
interrupt is outstanding. Don't serialize commands for retry.

Between records, save the open blocks and their content indexes, the current
turn's call IDs and Ur item IDs, and whatever the adapter still needs to
interpret the next record, such as a pending surrogate or retry outcome. Do
this once on preparation, not on each event. The new daemon resumes reading
at the saved record boundary. It doesn't send another `prompt` or `abort`.

For End, `SIGTERM` can unsubscribe from events before disposal and skip the
final stdout flush (`dist/modes/rpc/rpc-mode.js`, `shutdown`). Don't wait for
settlement after exit. Ur upgrades do not replace the separately installed Pi
package. End sessions before upgrading Pi itself; modules can load lazily.

## Repeatable check

Use a new temporary home, `PI_CODING_AGENT_DIR` and project. Set `PI_OFFLINE=1`
to suppress startup network checks. It does **not** disable provider requests.
Supply a temporary `models.json` with an `openai-completions` test provider,
dummy key, loopback `/v1` base URL and model `fixture`. Set the provider and
model defaults in `settings.json`. Exclude real credentials and check the
selected test provider and model before sending. Disable retries and cache
warming for deterministic request counts. For the signed upgrade check only,
set `httpIdleTimeoutMs` to `"disabled"` in the temporary settings. Pi's default
five-minute idle timeout can expire while the test holds a response open
across a build.

Stream a `read` call, verify the next request contains the actual fixture
contents, then stream two answer fragments. Hold the next response after one
fragment until cancellation. Send a follow-up to the same PID and check the
earlier conversation is in the provider request. Closing stdin while idle
exited with status 0. Record version changes and new orderings here, not as
rules in the session engine.
