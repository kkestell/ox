# What the harnesses tell us

[Milestone 2](../roadmap-2.md) implements [Pi](pi.md). The other two harnesses
are checks on the design, not dependencies of the build or the tests.

These examples come from Ox at `4e95502e`, in `docs/dev/harnesses/` and the
Go implementations listed below. The observations are version-specific. In
particular, the behavior Ox chooses to expose isn't always a facility the
underlying protocol provides.

## One prompt, one file read, one answer

| Question | Pi RPC | Claude Code stream-json | Antigravity ACP |
| --- | --- | --- | --- |
| How does a conversation start? | Start the process and inspect `get_state`. | Initialize the process with a chosen conversation UUID. | `initialize`, then `session/new` returns a native session ID. |
| Did the harness take the input? | A user `message_start`. A prompt response by itself isn't uptake. | The prompt UUID in a lifecycle event or a replayed user message. | No early acknowledgment. Ox treats a successful write as handoff. |
| Where is the call? | An assistant block and then execution records. | A `tool_use` in an assistant message. | A `tool_call` update. |
| Where is its result? | `tool_execution_end`, then repeated in other records. | A `tool_result` in a **user** message. | A `tool_call_update` for the call ID. |
| Where is the answer? | Deltas and a final message. | Stream events, with a fallback to result text. | Message chunks. The final prompt response contains no answer text. |
| Can the caller send again? | After settlement and outstanding controls are resolved. | A result can precede more work. Ox waits for idle with no outstanding input. | Ox waits for the prompt response. |

For all three, Ur can record one user submission, a call with its result and
an answer. It cannot rely on a user echo, an enclosing assistant message for
every call, a final copy of the text, or a result that also means idle.

## Interrupt while a tool is running

**Pi 1.10.0.** An `abort` is a command with its own reply. The run can settle
before that reply. Even the original prompt may still be awaiting its reply
while Pi works. See [the Pi cases](pi.md#interruption).

**Claude Code 2.1.312–2.1.345.** Ox observed an interrupt `control_response`,
then the tool error, an interruption notice, an error `result` and finally
`session_state_changed idle`. Cancelling input before uptake can instead give
cancellation and idle with no result. Ox releases held tool calls and finishes
the interrupt at different points. A background agent can also produce another
turn between a main result and idle. Background Bash or Monitor can instead
finish **after** idle and start new work without a user submission. Target
Interrupt at the current work, not the last prompt.

**`agy` 1.5.30.** `session/cancel` is a notification. It has no response to
wait for. The outstanding `session/prompt` request returns `cancelled`. The
same process can serve several ACP sessions; Ox deliberately launches a
separate process for each and gives it a private temporary directory.

A transport write, a control reply, the outcome of work, and permission to
start more work are four different facts. The adapter decides what evidence
it has for each. The holder can establish only the first.

## Approval and restart are different problems

Ox uses a Pi extension for approvals, Claude's `can_use_tool` control requests,
and ACP permission requests. A conversation may need a reply from the host
while the original request remains outstanding. A universal request/reply
lock would prevent the very response needed to make progress.

Ox resumes Pi from a file, Claude from a UUID, and `agy` from an ACP session
ID. None is the identity of the conversation in Ur. Reattaching to a surviving
process after `urd` restarts uses none of those resume mechanisms. Losing the
process is a different event. Milestone 2 retains the history but does not
resume a dead process.

## Where to look in Ox

Paths relative to `~/src/ox` at the revision above:

- `internal/server/lifecycle.go`, `inputs.go`, `history.go`: the session orders
  commands and events, and stores the changes the user should see.
- `internal/agent/agent.go`, `tracker.go`: the common operations and the
  distinction between accepting input, taking it and reporting idle.
- `internal/pi/agent.go`: `record`, `promptAnswered`, `settled`, `Interrupt`.
- `internal/claude/agent.go`: `assistantMessage`, `userMessage`, `turnResult`;
  `internal/claude/prompt.go`: `commandStarted`, `sessionState`, `Interrupt`.
- `internal/agy/harness.go`: `start`, `extensions`; `internal/acp/agent.go`:
  `prompt`, `update`, `answered`, `Interrupt`.

Ox stops its harnesses on shutdown. Ur keeps them running during a planned
upgrade, but can decline the upgrade while a command is in flight. For Pi,
that leaves the current conversation and parser state to hand over, not a
queue of commands to recover. Other harnesses have different safe points:
an ACP prompt request stays open for the entire answer.
