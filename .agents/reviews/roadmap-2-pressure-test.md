# Milestone 2 pressure test

Reviewed [the roadmap](../../docs/roadmap-2.md), [the harness comparison](../../docs/harnesses/README.md), [the Pi contract](../../docs/harnesses/pi.md) and [prior art](../../docs/prior-art/README.md) against Ur, Ox at `4e95502e` and installed Pi 1.10.0. References below are to the draft under review. No fixes applied.

**Verdict: keep the architecture and scope; revise the contracts before building them.** Opus and Astra completed independent reviews of the whole draft, with different instructions. Both flagged the closed-stdin case, draft lifetime and the upgrade test's timeout. The remaining findings are not claims of consensus. This report combines their findings with direct source checks and a framing calculation.

Keep one owner per session, native protocol state in the adapter, and a holder that knows only about the process and bytes. The distinction between a client's disposable replay window and the daemon's durable consumption point is essential: ACP can omit a final text copy. Preserve the same-PID, no-new-output and follow-up-context gates. These are stronger evidence than an identical-looking transcript. No second harness or event store is needed.

## Decisions before implementation

### 1. Target work, not the prompt that may have caused it (Task 1)

The state table allows Working without a submission, but Interrupt requires a current submission ID (roadmap lines 97–134). Ox's `docs/dev/harnesses/claude-code.md:681–689,726–728` describes a background command finishing after idle and starting another turn with no prompt. Ur would disable Send but have no target for Interrupt. End destroys the conversation's running context. This isn't a failure observed in Pi.

Give each stretch of work a stable Ur ID, including work that begins from Ready without Send. A submission ID deduplicates user input; a work ID guards Interrupt. Preserve it across adoption and include it in the summary. Test an unsolicited turn, interrupt it, then deliver the stale interrupt after another turn begins. No Claude implementation is needed.

### 2. The upgrade fixture needs the database, not just the checkpoint (Tasks 2, 4, 5)

The draft protects the holder and adapter checkpoint (lines 240–244, 299–301, 533–534). A valid checkpoint is useless if the new daemon can't open the database containing it. `crates/urd/src/store.rs:37–52` accepts only schema 0 or 1 and initializes only 0. `crates/ur/src/install.rs:29–73` replaces the bundle before waiting for the new daemon. Rebuilding the same source in Task 7 won't detect incompatibility between two schema versions.

Keep Milestone 1 disposable. Give the incompatible holder and database distinct versions and document how to start with fresh roots after stopping the test counters. Don't migrate counters or silently erase data. From the first real session on, require the next daemon to open or transactionally migrate the previous database before adoption. Keep a fixture with an open item, offset, pending write and checkpoint, paired with matching holder state. Finish that work with the current build, checking one result and one input. No migration framework is needed for the first schema.

## Specific failure cases for the gates

### 3. An accepted prompt can break the session list (Tasks 4, 6)

The sidebar derives a title from the first prompt, but only history bodies are split (lines 303–340, 356–362, 374–385). `crates/ur-protocol/src/frame.rs:6–23` refuses a line over 1 MiB. Using the draft's compact JSON examples and 1,048,448 ASCII `x` characters, Send takes 1,048,514 bytes and Pi's prompt 1,048,492, including LF. A summary using that full line as title takes 1,048,675. It fails on every initial watch, including for unrelated sessions.

`crates/urd/src/server.rs:114–119` closes the connection on write failure. Bound client IDs and summary fields by encoded size, and truncate the display title at a valid text boundary. Keep the full text in history. Test a near-limit single-line prompt, reconnect, and check that both sessions are listed and the original message is intact.

### 4. Holder acceptance can be followed by permanent input failure (Tasks 2, 4, 5)

The new holder acknowledges a payload before finishing the pipe write (lines 251–262). A child can close stdin and stay alive. Today `crates/ur-hold/src/serve.rs:240–244,348–357` drops the input side on `BrokenPipe`. After acceptance the daemon has already retired the payload. No reply or exit need ever arrive, and a second daemon can't tell if input is still possible.

Make a permanent forwarding failure observable across adoption, for example by stopping the child with a recorded reason. Don't retry a partially forwarded command as a new write or claim it was read. Test a child that closes stdin after a prefix and stays alive; restart around the failure and require a readable terminal outcome without duplicate input.

### 5. The attachment boundary must be observable even when nothing arrives (Tasks 2, 5)

Lines 290–292 require the daemon to drain through the attachment offset before expiring a timer. `crates/ur-hold/src/follow.rs` exposes `position()` but `wait()` consumes an equal notification and waits for more. If startup timed out during the outage and no reply exists, waiting for the first byte defeats the timer. A retained partial record can also reach that boundary without moving the committed offset.

Expose the first advertised end separately from blocking reads. Compare it to bytes inspected, not just bytes durably consumed. Add the inverse of Task 5's retained-reply case: no new bytes and either an empty backlog or an incomplete record. Both must permit startup failure.

### 6. Upgrade replaces the window too (Tasks 6, 7)

Lines 370–375 and 396–403 keep uncertain text and drafts in the window. `crates/ur/src/install.rs:50–55` quits that window after registering the new daemon. Kill the old daemon just before Send commits, then let install quit the client. Neither history nor the new composer contains the text.

Decide explicitly whether the upgrade promise covers unsent text. If it does, retain the draft and uncertain ID/text locally through client replacement, reconcile against history, and never auto-send. Test both sides of the commit. Otherwise say that drafts survive a disconnect only, not a client restart.

### 7. Scope Pi call correlation to the turn (Task 3)

[The Pi contract](../../docs/harnesses/pi.md) matches `toolCallId` within the work. One submission spans several Pi turns. Pi's `pi-ai/dist/api/openai-completions.js:233–256` accepts provider IDs and `pi-agent-core/dist/agent-loop.js:649–659` passes them through. A later turn reusing `call_0` could overwrite the first result. This is a constructed case, not a provider failure seen live. Use a fresh call map per Pi turn and test sequential turns reusing an ID alongside the reverse-order parallel case.

### 8. A lost helper and a lost launcher are different failures (Tasks 2, 5)

The authorization handshake at lines 225–238 solves daemon death with a surviving holder. It does not prove that every failed publication means no child started. `crates/ur-hold/src/serve.rs:135–175,192–199` spawns before rename. Kill the helper in between: its cleanup cannot run. A child ignoring stdin EOF can survive. `crates/ur-hold/src/list.rs::wait_for_start` can remove the now-unlocked pending directory and return `None`.

Limit the uninterrupted-start guarantee to daemon replacement. Resolve each reserved ID directly, rechecking publication across rename. Preserve an authorized but ambiguous start as possible holder loss, not a clean failure to spawn. Don't launch a replacement or signal an old PID. Test the two deaths separately with a controlled child and explicit cleanup.

### 9. Pi reports execution events for tools it never ran (Task 3)

In Pi 1.10.0, `pi-agent-core/dist/agent-loop.js:341–368,384–390,478–508,648–654` emits start before validation and even emits start/end for a truncated call that it refuses to execute. `isError` alone can't distinguish a rejected write from one that ran and failed. Pi's `docs/json.md:107` and the implementation distinguish them by the presence of `durationMs` on the final execution event; zero counts as present. Keep this rule in the Pi adapter. Test truncated arguments, failed validation, an attempted tool returning an error, and an exit before any result. Never infer that the file was untouched from an execution error.

## Test conditions

- Pi's `docs/settings.md:129–135` gives a 300-second HTTP idle default. Task 7 pauses a response across a build whose fixture allows 20 minutes (`crates/ur/tests/upgrade/install.rs:20,344`). Disable the idle timeout in the isolated fixture, not in user settings. Keep the test's hang deadline.
- If more than 128 revisions arrive during each snapshot, the next read can require another full snapshot (lines 343–368). Test that the client applies each complete snapshot even when the watch is ahead, and converges after output stops. No throughput measurement justifies a redesign yet.
- Exercise a very large unterminated native record. Bound working memory and avoid rescanning every prefix; don't apply the client line limit to redundant native summaries.
- Give Task 6 separate protocol and window checks. Assert that the trust warning precedes spawn and that the actual model is shown before the first Send. Splitting the work into two plans is optional.

## Verification limits

The reviewers read source; they did not execute the proposed gates. The parent checked the mechanisms against source and calculated encoded frame sizes. The first-prompt example depends on retaining the full title, not an existing Ur implementation. No new live Pi, GUI, fault-injection or signed-install test was run. Workspace lint and tests passed for the documentation import; they do not prove Milestone 2 behavior.
