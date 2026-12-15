# Narrow the holder input path

## Scope and coverage

Reviewed the staged Task 4 change from `5ae2d72` against the [Milestone 1.5 roadmap](../../docs/roadmap-1.5.md), the [pressure test](roadmap-1.5-pressure-test.md), the [plan](../plans/2026-12-15-009-narrow-holder-input.md), the [work log](../work/2026-12-15-009-narrow-holder-input.md), and `AGENTS.md`.

- The listener is absent from the poll set while a writer is open, even when another connection is queued. A full buffer leaves only the child's stdin in the input poll set. An idle or stalled writer cannot impede the control socket or the child's output. The pending buffer is capped at 64 KiB, writes to stdin are nonblocking, and pending bytes stay ahead of the next connection's bytes. A connection ending releases only its socket; it never drops the child's stdin.
- The event loop still reaps before servicing output and control, publishes the exit after EOF or the grace deadline, and drops input at reap. The watcher still handles Stop alongside output notifications. The daemon's drain, loss detection, and cleanup did not change. `setsid` and inherited-descriptor cleanup still run before publication; the daemon replacement test also retakes the lock while the original holder lives.
- The v2 fixture differs from v1 only in `version`. The writer and reader share the new format constant. Adoption ignores unsupported versions without signaling or deleting their directories. No live `close` API, command, or drain-on-close state remains. The ticker's EOF handling stays useful when its holder disappears. The Milestone 1 record is unchanged.

Gaps: no install, uninstall, signed upgrade, launchd restart, or installed `setsid` control. The installed app was not touched. Linux was linted, not run. Checked the poll set and the per-turn connection bound, not CPU consumption under contention. I read the implementation-stage mutation logs for the unchanged follower, exit/grace, session, descriptor, and unknown-version paths without rerunning those mutations. The revised backpressure test (F2) passed normally, but its blocking-stdin control was stopped at the user's request before a test result. The documentation-only fix (F5) was checked against source, not mutated.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Medium | Concurrency | Fixed | Empty writers could monopolize one input turn |
| F2 | Medium | Testing | Fixed | Stop could run before input was backed up |
| F3 | Medium | Testing | Fixed | The large-write probe drained before disconnect |
| F4 | Low | Testing | Fixed | The daemon's preserve-on-reject probe omitted format 1 |
| F5 | Low | Documentation | Fixed | The format specification promised every offset update |

## F1. Empty writers could monopolize one input turn

Medium · Concurrency · Fixed · `crates/ur-hold/src/serve.rs:348`

### Evidence

The staged input loop stopped on a full buffer, a would-block read, or an empty backlog. If each accepted connection was already closed and sent no bytes, the buffer never grew and the reads never blocked. With a steady backlog of those connections, the holder could stay in `pump` instead of handling output, Stop, or reap. In scratch, restoring the staged loop forwarded both disconnected writers in one turn, failing the new per-turn assertion.

### Fix

Accept at most one input connection per turn. Reaching EOF drops the writer and returns to the event loop. On the next poll, a queued connection wakes the listener immediately. This removes the inner accept retry at writer turnover and adds no timer or state.

## F2. Stop could run before input was backed up

Medium · Testing · Fixed · `crates/ur-hold/tests/holder.rs:327`

### Evidence

The staged test spawned a writer and released the child's output gate without waiting for the writer. The final write error could simply mean the holder had already stopped. In scratch, I forced that valid schedule with a channel and removed nonblocking stdin. The staged assertions still passed.

### Fix

Drive input from the test until it gets `WouldBlock` on both sides of two sequential control replies. There must be a pump between those replies: each reply goes to a new socket, and the next socket connects only after the prior reply. This rules out an unserviced socket as the explanation for one transient `WouldBlock`. Release the output gate and send Stop only then, leaving the input connection open.

## F3. The large-write probe drained before disconnect

Medium · Testing · Fixed · `crates/ur-hold/tests/holder.rs:301`, `crates/ur-hold/src/serve.rs:553`

### Evidence

The staged test read back the 300,000-byte payload while the first socket was still open. Only a short line remained to exercise disconnect, and whether it was in the holder buffer at EOF depended on scheduling. The original pending-discard control did fail, but it did not prove that the test would force the vulnerable handoff.

### Fix

Echo a short opening marker to establish the active connection, queue the second writer, and write 512 KiB plus the original UTF-8 and invalid-byte suffix before disconnecting. Read the large payload only after starting a third writer. The poll-set test also runs a deterministic handoff: both writers disconnect before the pump reads their respective last bytes and EOF. It checks the pending bytes at each turn, then reads them from the same pipe. Clearing pending at EOF fails immediately; returning false at EOF also fails. The live test rejected `5ae2d72`'s multiple-writer implementation.

## F4. The daemon's preserve-on-reject probe omitted format 1

Low · Testing · Fixed · `crates/urd/tests/holders.rs:66`

### Evidence

The direct v1 test called `Holder::open`, which does not own daemon cleanup. The daemon test only placed an unknown v999 directory on disk, so it could not catch a daemon that left future formats alone but deleted known-old data.

### Fix

Copy the real v1 fixture into the daemon's private roots and check that both rejected formats remain unlisted, retain their version and output, and produce diagnostics. Allowing v1 in scratch failed the list assertion; deleting it while rejecting it failed the on-disk check. Keep the existing fixture opener checks.

## F5. The format specification promised every offset update

Low · Documentation · Fixed · `crates/ur-hold/src/lib.rs:28`

### Evidence and fix

A watcher completes a partially sent line before sending the newest offset. Offsets that arrive in the meantime are not queued. The crate docs now say that a slow reader can skip intermediate offsets. They also distinguish the holder buffer from the kernel buffers and clarify the valid-version and exit-record boundaries. The `Holder::input` docs explain the single-reader handoff at the call site.

## Checks run

- `make lint` including Linux Clippy, `make test`, `make test-skip-adoption`, and `make test-client-window` passed. Inspected all four screenshots in `/tmp/ur-window-9efQo1`: two Running rows and enabled controls before replacement; retained rows and disabled controls offline; original child 86542 Exited with code 7 after replacement while child 86544 remained Running; dark minimum size aligned without clipping. The native test's holder and child PIDs were gone afterward.
- `make test-load` passed before and after the review edits: 20 rounds of 40 suites in each run, no failures.
- Scratch controls used `/tmp/ur-review9.R32Hr0` with its own Cargo target. Polling the listener with an active writer, handling two closed connections in one turn, discarding pending bytes at disconnect, EOF at disconnect, the pre-task merge, accepting v1, and deleting rejected v1 each failed the corresponding final test. The staged backpressure test's false pass was reproduced separately.

## Verdict

Ready to commit Task 4 with the review fixes. No design decision needed.
