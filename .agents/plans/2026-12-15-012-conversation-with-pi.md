# A conversation with Pi

## Goal

Build and test one conversation in `urd` for [Milestone 2, Task 1](../../docs/roadmap-2.md#1-a-conversation-with-pi) against `c7efe57`. A real Pi must read files, stream an answer, accept an interrupt and remember the conversation on the next prompt. Ur must show what happened without sending history back to Pi.

Drive the same engine directly from a live test and from ordinary tests. Don't change daemon behavior. The current holder mixes stderr into stdout and the counter drain discards the output.

## Gate 1. A live conversation

`make test-pi` runs the ignored `conversation::live::read_interrupt_follow_up` test. It needs Pi and Node, not credentials. Use one RPC child and a private loopback provider. Check the actual model before sending anything. Drive the following four requests by observed events, never sleeps.

1. Ask Pi to read two files by name. Check that neither file's distinct contents appear in request 1. Stream two indexed `read` calls with distinct IDs. Split the JSON argument strings across chunks and finish with `tool_calls`.
2. Check that request 2 contains both files' actual contents as tool results under the right IDs. Check both completed calls in Ur. Stream an answer prefix and withhold the suffix until Ur shows just the prefix while Working. Send the suffix and `stop`. Expect one complete answer and Ready.
3. Send a second prompt. Stream one fragment in response to request 3 and leave the response open. Once Ur shows the fragment, interrupt that work. Require Pi's aborted settlement and successful abort reply. Ur must retain the partial answer, report interruption and allow another Send without the provider finishing the response.
4. Follow up on the same PID and pipes. The RPC prompt must contain only the follow-up. Request 4 must include the first prompt, tool contents, completed answer and follow-up. Return a distinct answer and check it in Ur. Require exactly four requests. Close idle stdin, drain output and reap the child.

Report the Pi version, PID, model, thinking level and evidence for each step, not raw prompts or settings. Fail on unexpected requests or premature exit.

## Gate 2. Replay without Pi

`recorded_reads` replays the first prompt from the live run, starting with `get_state`. Check the outgoing commands against the recording and feed stdout through the production reader. Expect one work ID, one user item, two calls in order with exact arguments and results, one streamed answer and one successful outcome. Assert the additions and corrections as well as the final text. Repeated copies must change nothing. `agent_end` alone must not enable Send.

This and all remaining tests run under `make test` without Pi, network access or shared state. Use hand-built native records for unusual orders, not as substitutes for the recording.

## Gate 3. Pi's ordering and failure cases

### Interrupts and readiness

- `interrupt_compaction` requests an interrupt before any run evidence. Expect no command until `compaction_start`, then exactly one `abort` before the prompt reply. Deliver compaction end, `started`, aborted settlement and the abort reply. Check actions after every input. In a second case, interrupt compaction after a `stop` answer. The answer stays complete even though the work was interrupted.
- `reply_order` tests both orders of settlement and abort reply. For a started run, allow Send only after `agent_settled` and all pending prompt and abort replies. A refused interrupt can restore Working for active work, not declare it finished. Match both command and ID. Wrong or stale replies must not release new work.
- Also test `reply_order` when no run starts. A refused or `handled` prompt gets an explanation, not an answer. If no abort was sent, clear the interrupt intent and return to Ready immediately. **If `compaction_start` already triggered an abort and the prompt is then refused, return to Ready once the matching abort reply arrives.** No settlement will come. Keep the rejection as the outcome. Check that the next prompt inherits no interrupt. Unexpected `queued` or contradictory attribution fails the session.
- `retry_then_success` keeps visible output across an error, `agent_end`, retry and successful run. Expect no intervening Ready, extra user or empty block. The last assistant outcome wins. Also check an exhausted retry with its last error and a `length` stop reported as truncation.
- `start_and_exit` checks that only a successful `get_state` with provider and model ID enables Send. Preserve the reported thinking level. A refusal or missing model fails startup. End during startup or work requests Stop once. Drain through exit without reopening the session or waiting for settlement. Retain useful partials and distinguish an unexpected exit from user End.

### Tool calls

- `parallel_results` finishes the second of two same-name calls first. Inspect both items after each result. Only the matching one changes.
- `reused_call_id` reuses a native ID in a later turn of the same prompt. Require distinct items, both results intact and one work ID.
- `execution_evidence` checks a truncated write and a validation failure with start and end but no `durationMs`. Neither ran. An aborted incomplete read with `argumentsError` and no execution also didn't run. A duration of zero with `isError` means attempted and failed. Check a success with text and non-text results in order. Exit after execution starts without an outcome leaves the result unknown. No call stays active after exit.

### Records and text

- `record_boundaries` feeds the same records bytewise and together, including CRLF, split UTF-8, escaped newlines and Unicode separators. Assert identical items, no changes before LF and exact next offsets. An unfinished tail doesn't advance the boundary or erase earlier changes. Follow an `agent_end` over 1 MiB with a real record. Put a misleading nested `type` before the summary's top-level `type`. Check malformed input and an unterminated line beyond the cap with a small test limit.
- `split_surrogates` splits `\uD83D` and `\uDE00` across deltas with surrounding text and a separate thinking block. Expect exactly one emoji, no replacement character and no signature. Also check literal escapes, a changed final block, final-only content and strict rejection of an invalid ID.

## Gate 4. Session rules independent of Pi

Drive the session directly with ordinary conversations from [the harness references](../../docs/harnesses/). Inspect the module boundary too. No shared code should be able to match on a Pi event.

- `send_without_echo` checks that Send inserts one user item and enters Working before returning the prompt for writing.
- `finish_without_copy` finishes a block from additions alone.
- `call_outside_message` updates a standalone call with its result.
- `work_without_send` starts work from Ready with a new work ID and no user item.
- `interrupt_without_reply` finishes interrupted work and restores readiness on the adapter's word alone.
- `stale_interrupt` rejects the previous work ID before dispatch and accepts the current one.
- `allowed_actions` checks allowed and refused commands in all [six states](../../docs/roadmap-2.md#decisions), including an adapter without interruption. A refusal has no side effects.

## Design notes

### Ownership

Keep the items and engine private to `crates/urd/src/conversation`. `conversation.rs` connects one session and one Pi adapter synchronously, one input at a time. Keep blocking reads off that path. If necessary, scope a temporary `expect(dead_code)` to the unwired module outside tests.

`session.rs` owns ordered items, the current state and distinct increasing work and item IDs. Keep the current work ID in the state, not a separate field. Use one action calculation for display and validation. Expose changes by item ID: append, correct or finish in place. Keep one copy of growing text. Separate work outcome from permission to send and from the session's end reason.

`pi.rs` owns [launch options, commands and native events](../../docs/harnesses/pi.md). Keep native types private to `pi`. Return command bytes separately from session updates. Opening an item gives the adapter its Ur ID. Track pending replies and deferred interruption here. Send a deferred abort once preflight compaction, `started` or actual run start establishes a target. Cancel unsent intents when work finishes or the user chooses End.

### Reading stdout

Add workspace Serde and serde_json with `raw_value` to `crates/urd/Cargo.toml`. Read one whole line at a time under a documented **64 MiB cap**. Enforce it while reading, even without LF. `agent_end` repeats every message in the run, so Ur's 1 MiB client limit doesn't apply. Parse each line once with Serde projections that skip redundant bodies. An oversized line, invalid record or impossible correlation fails this session with a bounded diagnostic, not a dump of the line. Request Stop and preserve the failure through exit.

Count through LF, including any CR, and advance the applied offset only after handling the record, even for ignored records. Report an incomplete tail at EOF without masking the exit.

Borrow display deltas as `serde_json::value::RawValue` so a lone escaped surrogate doesn't fail envelope decoding. Join the pair per block or defer the undecodable suffix until authoritative content arrives. Don't decode through an eager tagged intermediate (`serde_json` 1.0.157, `src/de.rs:1282–1290`, `src/read.rs:1106–1126`).

Map content indexes to items per assistant message. Reconcile block endings and final message content by index and kind. Correct only differences. A `text_end` followed by an aborted message leaves a partial answer. Take complete arguments from `toolcall_end` and reconcile the final call block. Keep the native call ID map through execution and reset it at the next **turn**, not the next prompt.

### Live fixture and recording

Add a phony `test-pi` target using `scripts/test-named.sh '-p urd --bin urd' conversation::live::read_interrupt_follow_up`. Document prerequisites in `AGENTS.md`. Bind `127.0.0.1:0` before launch. In a fresh `TempDir` outside the checkout, create a home, agent directory and project. Write `models.json` and `settings.json` in the agent directory, substituting the bound port:

```json
{"providers":{"ur-local":{"baseUrl":"http://127.0.0.1:PORT/v1","api":"openai-completions","apiKey":"fake-key","models":[{"id":"fixture","name":"Fixture"}]}}}
```

```json
{"defaultProvider":"ur-local","defaultModel":"fixture","cacheWarming":"off","retry":{"enabled":false,"provider":{"maxRetries":0}}}
```

Clear the child environment. Supply only a trusted absolute tool PATH, private `HOME`, `PI_CODING_AGENT_DIR`, `PI_OFFLINE=1` and a private temp path if needed. Offline mode doesn't prevent provider calls. Run `pi --version` in isolation, then launch RPC in the project using the [reference flags](../../docs/harnesses/pi.md#launch) without a shell or model override. Require `ur-local/fixture`. Drain stderr separately, read stdout continuously and write only engine commands.

Bound HTTP reads and use `Connection: close`. Flush `text/event-stream` responses as `data: <JSON>\n\n` with `choices[0].delta`, `finish_reason` and a final `[DONE]` for completed responses. Accept a new connection while request 3 remains open. On every exit release gates, close sockets, kill and reap the owned child if necessary and join workers. Guard all waits including teardown against hangs, e.g. 60 seconds with `test hung: <phase>`.

Document one regeneration command: `UR_CAPTURE_PI=1 make test-pi`. In capture mode, collect the actual commands and stdout through the first settlement. When the test passes, save the recording under `crates/urd/tests/fixtures/pi/`. Sanitize paths, variable IDs, timestamps and system bodies in code before writing. Preserve order, ID relationships, argument fragments, repeated copies and fixture text. Inspect for secrets. Check in the small JSONL and a note with version, command and redactions. Replay with `include_bytes!`.

### Evidence for the fixture

Two disposable planning probes used Pi **1.10.0**. One saw four `POST /v1/chat/completions` requests, real `role:tool` contents, `text_end` before an aborted message and settlement before the abort reply. The follow-up included the first prompt, result and completed answer but not the interrupted fragment. The other saw two indexed reads with distinct `tool_call_id`s and a visible first delta while the provider withheld the second. Idle stdin EOF exited 0. These are observations, not a recording to reconstruct by hand.

Source references relative to the installed `@earendil-works/pi-coding-agent` package:

- `dist/modes/rpc/rpc-mode.js:237–247,315–380,586–603,658–670` covers preflight, commands, EOF and the SIGTERM flush exception. `dist/core/agent-session.js:755–762,1530–1596,1634–1668,2133–2143` covers compaction, retry, settlement and abort.
- `docs/json.md:11–18,48–109` and `dist/modes/json-event.js:1–27` show the wire deltas. `node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js:145–181,341–368,478–509,574–593,648–667` distinguishes truncation, validation and execution. `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js:162–207,229–265,365–431` shows indexed calls and block endings.
- `docs/models.md:45–65`, `docs/settings.md:13–24,129–139` and `docs/cli.md:100–103,123–142,200–211,246` describe the fixture settings and launch flags.

Check unfamiliar shapes against the isolated exchange and installed serializer. Record the tested version and new orderings in [the Pi reference](../../docs/harnesses/pi.md), not in session rules. Run `make lint`, `make test`, `make test-load` and `make test-pi` from fresh state. Inspect the recording and diff. Report results and anything not checked.

## What Task 2 inherits

- Connect one loop per session to the real holder. Handle cwd, Pi and Node PATH search order, separate stderr, format changes and agent routing on start and adoption.
- Use one ordered writer. Arm the one-minute startup timer on completed `get_state` write without losing an early reply. Handle lost holders and permanent write failures without resending.
- Assign stable session IDs and canonical directories. Add SQLite history, record-based retirement and the socket commands. Define the shared wire types in `ur-protocol` then, not in Task 1.
