# Concurrent sessions and history

[Milestone 2, Task 2](../../docs/roadmap-2.md#2-concurrent-sessions-and-history) at `6417301`.
Run the existing conversation engine against holders. Keep the installed daemon and its roots out of the checks.

| Files | Change |
| --- | --- |
| `crates/ur-hold/src/{lib,start,serve,layout,exit,holder}.rs`, `tests/{holder.rs,fixtures/}` | Format 3. Start in the selected directory with the resolved search path. Drain stderr separately, retain a short diagnostic tail, count stdout alone. Stop and report broken input. Reserve a holder ID before launch. Reject older directories intact. |
| `crates/ur-protocol/src/{lib,message}.rs`, `crates/urd/tests/daemon.rs` | Protocol 3: Start session, Send, Interrupt work and End. Check the wire form and previous-version refusal. |
| `Cargo.toml`, `Cargo.lock`, `crates/urd/Cargo.toml`, `crates/urd/src/{main,store}.rs` | Open SQLite under the daemon lock. Refuse incompatible history without modification. Store sessions and ordered items, not wire records. Mark abandoned work interrupted on restart. |
| `crates/urd/src/{server,holders,conversation}.rs`, `crates/urd/src/conversation/{pi,session,run}.rs` | Dispatch commands to one owner per session. Resolve Pi only at start. Record the holder association before spawn. Route published and late holders once. Keep blocked input off the session loop. Save submissions before sending, completed items as they finish and partial output on termination. Retire output only through complete records. Stop abandoned agents through verified holders, never by PID. |
| `crates/urd/tests/{sessions,holders}.rs`, `crates/urd/tests/fixtures/pi/`, `crates/ur/tests/upgrade/install.rs` | Exercise the daemon against a scripted RPC child in private roots. Update holder fixtures and allow the new database after startup, retaining the fresh-root check. |

Check every Task 2 gate: simultaneous work and competing Sends, working directories, stdout offsets, interrupt and follow-up on the same PID, End and reopen, blocked and broken input, failed launch and malformed output, unexpected exit, incompatible database, daemon death with no replay. Run `make lint`, `make test`, `make test-pi`, `make test-skip-adoption` and `make test-load`. Inspect the diff and verify cleanup.

No planned handoff, client streams, window changes, signed installation or migration of the old counter store.
