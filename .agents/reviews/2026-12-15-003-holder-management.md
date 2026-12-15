# Holder management (Milestone 1, task 4)

## Scope and coverage

The staged changes that implement `.agents/plans/2026-12-15-003-holder-management.md`: the holder requests and entries in `ur-protocol` (`message.rs`), `ur-hold`'s descriptor cleanup, `list`, `wait_for_start`, `Holder::remove`, and `Starter::start_excluding`, `urd`'s `store.rs`, `holders.rs`, and the changes to `server.rs` and `main.rs`, the tests in `crates/urd/tests/` and `crates/ur-hold/tests/holder.rs`, and the `Makefile`, `Cargo.toml`, `docs/roadmap.md`, and `AGENTS.md` edits. No brief exists for this task; the review checked the code against the plan, the departures the work log records, and task 4's gate in `docs/roadmap.md`.

The review traced each request from `server.rs` through `Holders` to the store and the holder directory, the lock order between the publication, list, and store locks, connection teardown with a blocked writer, shutdown with drains and subscriptions in progress, and each point where a killed `urd` can leave a row and a directory out of step: a directory with no row, a row with no directory, an exit stored with the directory still present, and a deletion cut short.

`holder_closes_descriptors_its_starter_leaked` is the one new test that builds against the base revision. Run there, in a copy of the base tree under `/tmp` with the new test file, it fails with `leaked`, so it checks the change. Every other new test uses an interface the change adds (`start_excluding`, the holder messages, `Store`) and cannot build there.

Six behaviors were removed one at a time. Adoption was removed by `make test-skip-adoption`. The other five were removed in a scratch copy of the staged tree under `/tmp`, with the test deadline cut to 10 s:

| Behavior removed from `urd` | Test | Result |
| --- | --- | --- |
| adoption (`--cfg ur_skip_adoption`) | `restarts_hang_without_adoption` | passes: the scenario hangs waiting for stored output after a restart |
| removal of stored segments | `holders_survive_twenty_restarts` | fails: `test hung: removing stored segments` |
| a subscription advances by the chunk's length (it repeats one byte) | `holders_survive_twenty_restarts` | fails: `noncontiguous subscription`, offset 6 where 7 was due |
| the exit record is stored | `holders_survive_twenty_restarts` | fails: the stopped holder is not `exited` after the next restart |
| the database is closed on a signal | `holders_survive_twenty_restarts` | fails: `ur.db-wal` remains after `SIGTERM` |
| a directory whose final status is stored is removed at startup | `startup_reconciles_missing_and_already_stored_directories` | fails: the leftover directory remains |

A live `urd` in temporary roots answered the request paths the tests do not reach. A start with arguments `ur-ticker` rejects answered `started`, then the watch reported exit code 2 and a subscription from 0 replayed the usage line. A subscription one byte past the end and a stop of the ended holder each answered `error` and left the connection open. Two stops of one running holder each answered `stopping`, and the watch reported signal 15 once. With one subscriber that never read, `urd` stored 2 MiB of that holder's output, answered another client, exited 0 on `SIGTERM`, left no `ur.db-wal`, and logged only `serving` and `stopping on signal 15`.

Gaps:

- `make test-load` was not run in this review. The work log reports it passing.
- The remaining mutations the work log lists were not repeated: wrong PIDs, skipped or repeated ticks, the outage marker, a partial final tick, a stale build identifier, and the ID exclusion.
- `make install` and `make test-spike` were not run, by instruction. `urd` started by launchd was not checked.
- Linux is covered by Clippy for the Linux target only. No test ran on Linux, where `urd` links the system SQLite.
- Two concurrent starts and a holder publishing while `urd` lists the directory were traced, not reproduced.

## Summary

No findings.

## Checks run

- `make lint`: passed, including Clippy for `x86_64-unknown-linux-gnu`.
- `make test`: passed, 50 tests and two ignored.
- `make test-skip-adoption`: passed in 10.76 s.
- `holder_closes_descriptors_its_starter_leaked` against the base revision: failed, as it must.
- The five mutation runs in the table above: each failed its test.
- The live probe described above, against `target/debug/urd` in temporary roots.
- `pgrep` for `ur-ticker`, `ur-hold`, and build-directory `urd` before and after the runs: none left.

## Verdict

The change meets task 4's gate and needed no fix. The store keeps output contiguous by construction, the drain orders output, exit record, and directory removal so that a `urd` killed between any two of them recovers on the next start, and a slow or vanished client holds up only its own threads. The work log's departures from the plan hold up: renaming a finished directory before deleting it is what lets a kill during deletion recover, which the gate's random `SIGKILL`s can reach, and the ID exclusion extends the holder directory's existing no-reuse check to IDs that now outlive their directories. `make lint`, `make test`, and `make test-skip-adoption` pass.
