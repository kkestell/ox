# Narrow the holder input path

Task 4 of [Milestone 1.5](../../docs/roadmap-1.5.md). Tasks 1 to 3 removed SQLite, the byte service and the tail viewer. `urd` never calls `close_input`; only two holder tests do.

## Holder (`crates/ur-hold/src/serve.rs`)

- `Input` holds one optional `writer` instead of `writers` and loses `closing`.
- `Input::interests` polls the listener only while `writer` is `None`. A queued connection keeps the listener readable, so polling it with a writer open would spin. It polls the writer while `pending` has room and `stdin` for `POLLOUT` while `pending` has bytes, as now.
- `Input::pump` writes `pending` to `stdin`, then alternates: with no writer, accept at most one connection; with a writer, read it until `pending` is full, it would block, or it reaches end of file. At end of file (or a read error) drop the writer and accept the next queued connection in the same turn. It returns false only when the child has closed its input (`BrokenPipe` or a zero write), as now.
- `accept` is shared with `ctl`, which still accepts every queued connection. The input side takes the first accepted stream only, so it calls `listener.accept()` itself through a small helper that returns one stream or none; `accept` for `ctl` stays.
- Remove `Commands::close`, the `CLOSE` arm in `Watcher::receive` and the close branch in `Serve::control`. `Commands` keeps only `stop`; collapse it to a `bool` if that is shorter.
- Unchanged: output watcher, Stop, kill delay, output grace, `setsid`, `close_inherited`, nonblocking input.

## Interface

- `Holder::close_input` and `layout::CLOSE` go.
- `layout::FORMAT` becomes `2\n`; the module comment says version 2.
- New fixture `crates/ur-hold/tests/fixtures/v2/fixture2`: the v1 files with `version` `2\n`. `v1/fixture2` stays as a rejected format.
- `crates/ur-hold/src/lib.rs` documents the version 2 directory and socket format, holder start, status and version rejection, replacing the pointer to `docs/roadmap.md`. `docs/roadmap.md` is unchanged.
- Unknown-version tests (`holder.rs` unit test, `urd` fixture test) write `999\n`, not `2\n`. The `urd` fixture helper copies `v2`.

## Tests (`crates/ur-hold`)

- Delete `input_reaches_the_child_and_close_gives_end_of_file` and `close_drains_more_than_one_input_buffer`. Move the UTF-8 and invalid-byte payload into the new order test.
- New `input_connections_reach_the_same_child_in_order`, child `/bin/cat`: connection 1 writes 300,000 bytes; connection 2 connects while 1 is open and writes a line; connection 1 writes a last line and disconnects; connection 2 disconnects; connection 3 writes a marker. Output is exactly the bytes in that order and the holder is still running (cat exits on EOF, so an EOF would cut the output short).
- New `child_that_ignores_input_still_writes_and_stops`: a child that never reads stdin, a writer thread pushing 4 MiB into `in`, a FIFO gate releasing one output line, then Stop. The exit record is `signal 15` and the writer's `write_all` fails.
- New unit test in `serve.rs`: `interests` includes the listener with no writer and excludes it with one.
- `format_1_fixture_reads_as_an_exited_holder` becomes a v2 test; a new assertion that `Holder::open` on `v1` returns `Unsupported` and leaves the files.

## Gate evidence (mutations, in a scratch copy with its own target dir)

| Gate | Mutation | Expected failure |
| --- | --- | --- |
| Listener not polled with a connection open | always push the listener in `interests` | unit test |
| Every byte in order, no EOF | drop the input (EOF) when a writer disconnects; discard `pending` on disconnect | order test |
| Ignored stdin, output and Stop work | make `stdin` blocking | ignored-input test hangs |
| Lone write wakes a follower | watchers get only the offset at connect | `follower_hears_a_lone_write` hangs |
| Exit includes final output | publish exit at reap without waiting for output EOF | `exit_record_counts_output_written_just_before_exit` |
| Descendant can't block cleanup | ignore the output grace deadline | `exit_record_waits_the_output_grace_when_output_stays_open` hangs |
| Leaves the process group; no inherited lock | skip `setsid`; skip `close_inherited` | `holder_leaves_its_starters_session_and_outlives_it`; `holder_closes_descriptors_its_starter_leaked` |
| Unknown versions rejected, not deleted | accept any version | `holder.rs` unit test, v1 test, `urd` fixture test |

Then `make lint`, `make test`, `make test-skip-adoption`, `make test-client-window` (inspect screenshots), `make test-load`.
