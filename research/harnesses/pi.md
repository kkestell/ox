---
covers: >-
  Observed Pi RPC launch, commands, records, and behavior.
does_not_belong:
  - How Ox uses Pi, or behavior without an observed version.
---

# Pi

Keep these notes up to date as we learn more about Pi.

These observations are for Pi 1.10.0. Ur's `docs/harnesses/pi.md` at `18daf0a`
records the macOS loopback-provider probes, using a temporary home, agent
configuration, and project. Extension UI and compaction notes also draw on Ox's
RPC probes.

## Launch and RPC

Pi starts RPC mode with `pi --mode rpc`. There was no handshake or unsolicited
output; `prompt` or `get_state` worked as the first command. Stdin and stdout
carry one JSON object per line. Responses echo the command and its ID; events
carry no command ID. A malformed input line produced a failed response with
`command: "parse"` and no ID, and the next command worked. EOF and process
signals during a text stream ended the process without the settlement or command
reply produced by RPC `abort`.

`PI_CODING_AGENT_SESSION_DIR` changes session storage; `--session-dir` overrides
it. `get_state` reports the session path before the file exists, unless
`--no-session` is set. A session file begins with a version 3 header containing
`id`, `timestamp`, and `cwd`. `--session` with an absolute path restores the
recorded working directory; it fails if that directory is gone. `--fork` writes
a new session in the launch directory with the earlier history, even if the old
directory no longer exists. An absolute `--session` path naming a nonexistent
file instead starts a new session.

## Models and effort

`get_available_models` supplies `reasoning` and `thinkingLevelMap`, which Pi
uses to derive the result of `get_available_thinking_levels`. Without reasoning
the only level is `off`; otherwise Pi excludes levels mapped to `null`, and
offers `xhigh` and `max` only when mapped. `get_state` reports the effective
model and effort. RPC `set_model` does not change saved defaults.

Pi dispatches RPC input lines without awaiting the previous command. A
`set_thinking_level` sent immediately after `set_model` can apply before the
model changes. Both settings changed during a held tool call reached the next
provider request. `--session` restored the session's last model and level;
explicit `--provider` and `--model` overrode them.

## Prompts, output, and settlement

- An idle `prompt` with `streamingBehavior: "steer"` starts a run. The
  standalone `steer` command only queues the text while idle. The next plain
  prompt starts the run and both messages can reach the provider together.
- A plain second prompt during a run was refused. `prompt` with `steer` or
  `followUp` streaming behavior queued it and emitted `queue_update` before the
  reply. Steers ran before follow-ups. The user `message_start` marks uptake,
  not the reply with `disposition: "queued"`.
- A steer during automatic threshold or overflow compaction queued and was
  delivered once afterward. During manual `compact`, the same request failed and
  did not queue. `set_steering_mode` saves a global setting. An extension input
  dialog awaited by `turn_end` keeps the step open and prompts queue while it
  waits.
- A split emoji appeared as two escaped UTF-16 surrogates in separate
  `text_delta` records. Neither delta was a standalone Unicode scalar;
  `text_end` contained the full text.
- One run can have several turns under a single `agent_start` and
  `agent_settled`. Parallel tools ended in completion order, but tool result
  messages preserved call order. An HTTP 429 retry emitted `auto_retry_start`,
  an `entry_appended` with a `context_edit`, then another `agent_start` for the
  same prompt. The terminal event is `agent_settled`; `agent_end` can precede
  retry or compaction.

## Interruption

`abort` replies after `agent_settled` with `aborted: true`. A steer queued while
text was streaming survived the abort and reached the provider with the next
prompt. A steer queued during a running Bash call instead entered an aborted
turn after the interrupted tool result and was present in history on the next
request. A queued follow-up also survived abort. Sending `clear_queue` before
`abort` prevented queued steers from appearing in either run; the `clear_queue`
reply listed the removed `steering` and `followUp` texts.

## Extensions and tools

- `ctx.ui.setStatus(key, text)` emits an `extension_ui_request` with `method:
  "setStatus"`, `statusKey`, and `statusText`. Clearing the entry omits
  `statusText`. `pi.events` is shared by extensions in the same process.
- `@specode/pi-subscription-usage` 2.0.0 emits `subscription-usage/status/v1` in
  RPC mode. `ready` includes usage windows with `usedPercent` and, when known,
  `windowMinutes` and Unix-second `resetsAt`; `unavailable` reports the absent
  reading.
- File tools strip a leading `@` and convert `file://` URLs to local paths.
- A stdio MCP probe observed protocol version `2025-11-25`. Tool calls carried
  `_meta.progressToken`; a timed-out call sent `notifications/cancelled` and
  produced an error tool result.
