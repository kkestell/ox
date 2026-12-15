# Protocol and daemon core (Milestone 1, task 3)

## Scope and coverage

The staged changes that implement `.agents/plans/2026-12-15-002-protocol-daemon-core.md`: the `ur-protocol` crate (`paths.rs`, `message.rs`, `frame.rs`, `connection.rs`), `urd` (`main.rs`, `lock.rs`, `log.rs`, `server.rs`, `stand_in.rs`) and its integration tests, the move of `ur register` and the live install test to the new handshake, and the `Makefile`, `Cargo.toml`, `docs/roadmap.md`, and `AGENTS.md` edits. No brief exists for this task; the review checked the code against the plan and against task 3's gate in `docs/roadmap.md`.

Each gate item was matched to a test, and each test was run against a `urd` with the behavior removed, in a scratch copy of the workspace under `/tmp`:

| Gate item | Test | `urd` with the behavior removed |
| --- | --- | --- |
| protocol version, build identifier, PID of the launched process | `handshake_reports_protocol_build_and_pid` | welcome with a constant PID, another build, or protocol 0: fails each time |
| a different protocol version gets an error and is disconnected | `client_with_another_protocol_version_is_refused` | no version check: fails |
| the client list shows name, build identifier, PID | `client_list_shows_each_connected_client` | client never removed, `urd`'s PID in place of the client's, name in place of the build: fails each time |
| a second `urd` blocks while the first serves, then takes over | `second_urd_takes_over_when_the_first_exits`, `waiting_take_tries_the_lock_once` | lock never taken: no wait logged; no wait: contender exited; retrying: two tries instead of one |
| a second `urd` exits with an error only after its lock wait | `second_urd_gives_up_when_the_lock_stays_held` | no wait: exited early; unlimited wait: hang guard fired |
| serves over a socket file from a killed `urd` | `urd_serves_over_a_socket_left_by_a_killed_urd` | bind at `urd.sock` with no rename, leftover `urd.sock.new` kept: fails each time |
| status 0 on `SIGTERM` and `SIGINT` | `urd_exits_with_status_0_on_sigterm_and_sigint` | neither signal handled, only one handled, status 1 on a signal: fails each time |

The same runs showed that `handshake_reports_protocol_build_and_pid` fails when `urd` leaves the state directory's mode alone and when it starts the stand-ins outside a bundle.

Every test the change adds uses an interface the base revision does not have (`Paths`, `Connection`, `read_message`, the message types), so none can build there and none was run against it.

Gaps:

- `make test-spike` and `make install` were not run, by instruction. `ur register` and `install_spike.rs` compile and lint against the new handshake but were not run against launchd.
- The stand-ins were checked from a bundle with an ad hoc signature, started by hand with temporary roots. `urd` started by launchd was not checked.
- Linux is covered by Clippy for the Linux target only. No test ran on Linux.

## Summary

| ID | Severity | Category   | Fix   | Title                                                         |
| -- | -------- | ---------- | ----- | ------------------------------------------------------------- |
| F1 | Low      | Simplicity | Fixed | `urd` refuses a hello that would overflow the client list     |

## F1. `urd` refuses a hello that would overflow the client list

Low · Simplicity · Fixed · `crates/urd/src/server.rs:83`

`Registration::add` inserted the client, serialized the whole client list with the largest request ID into a sink while holding the registry lock, and removed the client again if the line exceeded 1 MiB. `handle` then refused the connection with `cannot list another client`, a third refusal beside the two the plan defines, and `docs/roadmap.md` recorded it as a protocol rule. `a_large_hello_cannot_break_the_client_list` covered it.

The list reaches 1 MiB only when a client sends a name or build identifier of about that size. The clients are `ur`, `ur-register`, and `install-spike`, the socket sits in a directory only the user can enter, and the plan does not ask for the rule. Every connection paid for a serialization of the list to guard a state no client produces.

### Evidence

A raw hello with a 1 MiB name is the only input that reaches the refusal; the removed test built one. Without the check, a `list_clients` request made while such a client is connected fails in `write_message` with `message too long`, and `urd` drops the requester and logs `dropping a client: message too long`. Other connections and `urd` itself are unaffected.

### Fix

`Registration::add` inserts the client and returns the guard. Removed the refusal from `handle`, the test, and the sentence in `docs/roadmap.md`. An oversized list fails the request that asks for it, through the line limit `write_message` already enforces.

## Checks run

- `make lint`, before and after the fix: passed, including Clippy for `x86_64-unknown-linux-gnu`.
- `make test`, before the fix: passed. After the fix: passed in 3 of 3 runs.
- Mutation runs of the daemon integration tests and the lock unit test in a scratch copy under `/tmp`, listed in the coverage table. Each failed the test named for its gate item.
- `make bundle SIGN_IDENTITY=-`, then the bundle's `urd` with temporary roots: both stand-ins wrote lines, `urd.log` has `serving`, `SIGTERM` gave status 0 and `stopping on signal 15`, and removing the directory ended the stand-ins.

## Verdict

The protocol crate and the daemon core meet task 3's gate, and every gate item has a test that fails when the behavior is removed. The code needed no behavioral change for normal use. F1 removed a refusal for a client list no client produces. `make lint` and `make test` pass.
