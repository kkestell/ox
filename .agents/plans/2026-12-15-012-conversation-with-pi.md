# A conversation with Pi

[Milestone 2, Task 1](../../docs/roadmap-2.md#1-a-conversation-with-pi) at `ac18d20`.
Prove that Ur can follow and control one real Pi conversation. Exercise the
same private engine in live and ordinary tests. Don't change what a running
`urd` does.

## Files

| File | Change |
| --- | --- |
| `crates/urd/src/main.rs` | Declare the private conversation module. |
| `crates/urd/src/conversation.rs` | Drive one session and its Pi adapter synchronously, one input at a time. |
| `crates/urd/src/conversation/session.rs` | Own ordered items, item and work identities, state and allowed actions. |
| `crates/urd/src/conversation/pi.rs` | Launch arguments, RPC commands, reading stdout and interpreting Pi records. Keep native types and pending replies here. |
| `crates/urd/src/conversation/tests.rs` | Replay real traffic and exercise unusual orderings and session rules. |
| `crates/urd/src/conversation/live.rs` | Run an isolated Pi with a scripted loopback provider. |
| `crates/urd/tests/fixtures/pi/` | One small, sanitized real exchange, identified by Pi version. |
| `crates/urd/Cargo.toml` | Add the dependencies needed to read and write JSON and run the checks. |
| `Makefile` | Add `test-pi` using `scripts/test-named.sh`. |

## Gates

1. **Live.** `make test-pi` needs Pi and Node, not credentials. Use a fresh
   home, agent directory and project, dummy key, separate stderr and only a
   local provider. Verify the actual model before prompting. Have Pi read two
   files. Verify their contents first reach the provider as the right tool
   results. Withhold the answer suffix until Ur has the prefix, then check
   one completed answer. Interrupt a second answer while the provider is
   still streaming. Keep the partial answer. Follow up on the same process:
   send only the new prompt and verify Pi supplies earlier context. Report
   the version tested. Clean up on failure as well as success.
2. **Replay.** Feed recorded stdout through the production reader without Pi.
   Check the commands, one user item despite echoes, the calls and their
   results, growing text without duplicate final copies, and the outcome.
   Capture and inspect the fixture during development, not in a permanent
   recording mode.
3. **Pi behavior.** Use [observed exchanges](../../docs/harnesses/pi.md) and
   focused examples. Treat a missing or `unknown` model as unavailable.
   Match replies to commands. Test settlement and abort replies in either
   order, prompt refusal, retry, interruption during compaction, and exit
   with unfinished work. Don't reopen Send on `agent_end` alone. Preserve
   completed answers across later interruption. Match reversed parallel
   results and reused call IDs in successive turns. Distinguish a call that
   didn't run, a failed execution and an unknown outcome. Handle fragmented
   records, split Unicode escapes and large summaries. Bound input and reject
   malformed records at the Pi boundary. Never apply an incomplete line.
4. **Session rules.** Check the [six states](../../docs/roadmap-2.md#decisions)
   and their actions, including stale interrupts and End. Support a prompt
   without an echo, text without a final copy, standalone calls, work without
   a submission and interruption without a reply. No session rule matches on
   a Pi event. Update items in place; no second transcript or change protocol.

Run `make lint`, `make test`, `make test-load` and `make test-pi`. Follow
[AGENTS.md](../../AGENTS.md). Ordinary tests need neither Pi nor a provider.

## Outside Task 1

No holder, database, socket or window changes. No second adapter, harness
framework, new concurrency runtime or recording infrastructure. Task 2 will
connect the engine to real holders and deal with supervision and persistence.
