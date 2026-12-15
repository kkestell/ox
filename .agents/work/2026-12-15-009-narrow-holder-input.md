# Narrow the holder input path: work log

Plan: [2026-12-15-009-narrow-holder-input](../plans/2026-12-15-009-narrow-holder-input.md). Task 4 of [Milestone 1.5](../../docs/roadmap-1.5.md).

## Changes

- **One input connection.** `Input` holds `writer: Option<UnixStream>` instead of `writers` and has no `closing` flag. `interests` polls the listener only while `writer` is `None`; with a writer it polls the writer while the 64 KiB buffer has room, and `stdin` for `POLLOUT` while bytes are pending, as before. `pump` accepts one connection when idle and reads it until the buffer is full, it would block, or it ends. At its end (or on a read error) it drops the writer and yields to the event loop. The review changed this from accepting the next connection in the same turn: an empty connection uses no buffer space, so a steady queue could otherwise keep `pump` from returning. `pump` returns false only when the child has closed its input, so ending a connection never gives the child EOF.
- **`close` removed.** `Holder::close_input`, `layout::CLOSE`, the `Commands` struct, the close arm in `Watcher::receive`, the close branch in `Serve::control` and the comment about draining after close are gone. `receive` and `exchange` take a `&mut bool` for Stop. Output watchers, Stop, the kill delay, the output grace, `setsid` and `close_inherited` are unchanged.
- **`accept`.** Returns one connection or `None`. `control` loops on it for `ctl` (every queued follower or Stop is accepted, as before); `pump` calls it once per idle turn.
- **Format 2.** `layout::FORMAT` is `2\n`. New fixture `crates/ur-hold/tests/fixtures/v2/fixture2` (the v1 files with `version` `2\n`). `v1/fixture2` stays as a rejected format. Unknown-version tests write `999\n`. The `urd` fixture helper copies `v2`.
- **Documentation.** The `ur-hold` crate docs specify the version 2 directory and sockets, holder start and status, and rejection of other versions. `docs/roadmap.md` is unchanged.

The crate docs replace the pointer to the historical Milestone 1 specification. They distinguish the holder's buffer from kernel buffers and explain that a slow follower may skip intermediate offset notifications.

## Decisions

- The ticker's `eof` echo stays. With `close` gone, the holder never gives the child EOF while it runs, but a killed holder still closes the pipe, and `killed_holder_is_reported_lost` relies on the ticker's behavior then.
- The `urd` fixture test copies both v1 and v2 into private roots. It requires the v1 and unknown-version (`999`) directories to stay unlisted and on disk. `Holder::open` also directly rejects both versions.
- The order test opens the second connection after the child echoes the first connection's opening marker. It disconnects both before reading back the first connection's large payload. The unit test separately forces the final bytes and EOF of one connection to arrive in the same turn, and checks that the bytes remain pending instead of relying on that ordering in the live test.

## Tests

- Deleted `input_reaches_the_child_and_close_gives_end_of_file` and `close_drains_more_than_one_input_buffer`. Their UTF-8 and invalid-byte payload and large write moved into the order test.
- `input_connections_reach_the_same_child_in_order` (new), child `/bin/cat`: connection 1 writes `start\n` and the follower sees it. Connection 2 connects and writes `queued\n`. Connection 1 writes 512 KiB and a UTF-8 line with `\xff` and disconnects; connection 2 disconnects; connection 3 writes `marker\n`. The follower reads the exact remainder in order, and the holder is still running (cat exits at EOF).
- `child_that_ignores_input_still_writes_and_stops` (new): a shell child that never reads stdin. The client encounters `WouldBlock` twice with two sequential `ctl` replies between attempts, so the input loop had a chance to drain the socket. Only then does the FIFO release `after\n` and the test send Stop with the writer still open. Exit record: `signal 15`, end 12.
- `input_polls_the_listener_only_without_a_connection` (new unit test in `serve.rs`): with no connection the poll set is exactly the listener; after `pump` accepts one of two connections, it is exactly that connection. Both writers then send bytes and disconnect. The test checks which bytes are pending on each turn and reads them in order from the same stdin pipe.
- `format_1_fixture_is_rejected_and_kept` (new) and `format_2_fixture_reads_as_an_exited_holder` (was format 1).

## Gate evidence

The implementation-stage mutations below ran against the pre-review tests in `/tmp/ur-mut9/src` (rsync copy without `.git`) with `CARGO_TARGET_DIR=/tmp/ur-mut9/target` (`target-setsid` for the cfg build), one at a time, each file restored after its run, by `/tmp/ur-mut9/mutate.sh`. The [review](../reviews/2026-12-15-009-narrow-holder-input.md) records the independent controls for the final tests.

| Gate item | Mutation | Result |
| --- | --- | --- |
| Listener not polled with a connection open | push the listener on every turn, as before this task | unit test: poll set `[listener, writer]`, expected `[writer]` |
| Every byte in order, no EOF | a writer's end drops the input side (EOF) | order test: the next connection is refused |
| Every byte in order | discard pending input when a writer ends | order test hangs: bytes missing |
| One connection at a time | the previous holder (`HEAD`'s `serve.rs`, `layout.rs`, `holder.rs`), which merges writers | order test fails 5 of 5: `queued\n` before the first connection's last line. The final test passes 5 of 5 on this build |
| Child that doesn't read can write and be stopped | leave `stdin` blocking | ignored-input test hangs |
| Lone write wakes a follower | send a watcher only its first offset | `follower_hears_a_lone_write` hangs |
| Exit includes the final output | publish the exit record at reap | `exit_record_counts_output_written_just_before_exit`: `last\n` without `late\n` |
| A descendant can't block cleanup | ignore the output grace deadline | `exit_record_waits_the_output_grace_when_output_stays_open` hangs |
| Leaves the starter's process group | `--cfg ur_skip_setsid` | `holder_leaves_its_starters_session_and_outlives_it`: `getsid` assertion |
| Doesn't inherit the daemon's descriptors | skip `close_inherited` | `holder_closes_descriptors_its_starter_leaked`: child sees the leaked descriptor |
| Unknown versions rejected | `Holder::open` accepts any version | `open_rejects_an_unknown_version`; `format_1_fixture_is_rejected_and_kept`; `urd` fixture test lists `fixture3` |

My first listener mutation pushed the listener twice when idle, so the unit test failed at its idle assertion instead of the open-connection one. The table shows the corrected mutation, which fails at the open-connection assertion. Two other first attempts used a `|`-delimited Perl pattern containing `\|`; one didn't apply and one broke the file. Both were rerun with `#` delimiters; the table shows the reruns. The first version of the order test wrote the first connection's last line before reading anything back; it passed 5 of 5 against the previous holder, so it was restructured as described above.

The daemon lock is opened close-on-exec by std, so skipping `close_inherited` alone doesn't leak it; the leak test covers the holder's own defense, and the `urd` replacement test (a new daemon takes the lock while the old daemon's holders run) passes.

## Checks

On the pre-review state (the [review](../reviews/2026-12-15-009-narrow-holder-input.md) records the final reruns):

- `make lint`: pass.
- `make test`: pass.
- `make test-skip-adoption`: pass (1 passed, the named test ran).
- `make test-client-window`: pass. Screenshots `/tmp/ur-window-2UEsu1/{before,offline,after,minimum}.png` inspected: two Running rows with Stop enabled; offline notice with controls disabled and rows retained; after the restart the first holder shows "Exited · code 7" (its `exit 7` went through the version 2 `in` socket) with Stop disabled, the other Running; dark minimum size aligned.
- `make test-load`: pass, 20 rounds of 40 suites, 0 failures.

## Not checked

- `make test-upgrade` and `make test-skip-setsid` were not run (reserved for the milestone gate). The installed build on this Mac writes format 1 holders, which this build rejects; that matters only if user holders exist at upgrade time, and the gate requires none.
- The spin itself (CPU use with a queued connection) was not measured; the gate is checked through the poll set.
- Linux: `make lint` checks the holder for Linux; no test ran on Linux.
