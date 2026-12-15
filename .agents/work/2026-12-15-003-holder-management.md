# Holder management

## Plan

`.agents/plans/2026-12-15-003-holder-management.md`

## Summary

Task 4's gate runs against real daemons, holders, tickers and SQLite in private roots. The client does not issue holder requests yet.

## Departures from the plan

- A finished holder still owns its ID in SQLite. `Starter::start_excluding` rejects a reserved ID before launch. `Holder::remove` first renames the directory back to `.start-<id>` so a crash during recursive deletion cannot leave a published directory with missing metadata. Startup already clears unlocked starts.
- A publication mutex keeps the database and watch list in the same order for concurrent starts. The store inserts only new holders and rejects duplicates. Closing a client does not take its write lock: shutdown must interrupt a blocked write.
- The restart test waits for the in-memory offset after observing the SQLite commit, checks live delivery before the first restart and follows the outage marker through a known byte position. Added coverage for reserved IDs, missing directories and directories left after storing an exit.

## Checks run

- `cargo build --workspace`, `make lint` (including Linux Clippy), `make test` — passed; 50 tests passed and two ignored.
- `make test-skip-adoption` — passed: the scenario hung waiting for output after restart. Repeated with `UR_SKIP_ADOPTION_URD` pointing at a wrapper that `exec`s the normal daemon on launches 1–20 and the broken build only on launch 21. The final survivor's advance check caught it.
- `make test-load` — 20 rounds of 40 suites passed. After two earlier runs, `ps` found nine sleeping test tickers. The lost holder's directory had already vanished, so the directory guard could not find its child. Removed those test processes and added a separate child guard to that test only. Another 320 runs of `--exact killed_holder_is_stored_as_lost` in a private working directory left no ticker there (`lsof -c ur-ticker -d cwd`).
- In a scratch copy, changed one behavior at a time, rebuilt `ur-hold` when changing it or `ur-ticker`, then ran `cargo test -p urd --test holders -- --exact holders_survive_twenty_restarts` with a 10 s hang deadline. Wrong persisted holder/child PIDs and a false welcome PID failed identity or readiness checks. Skipped/repeated ticks, a missing/duplicated marker, ignoring stop, a partial final tick, wrong signal/code, missing final echo, retained segments/directories, wrong subscription offsets/bytes, no live delivery, a stale build and skipping database close each failed its check. Removing descriptor cleanup, ID exclusion and missing-row reconciliation also failed their focused tests.

## Manual verification

From the workspace root, start a fresh daemon:

```sh
d=$(mktemp -d /tmp/ur-XXXXXX)
export UR_STATE_DIR="$d/s" UR_DATA_DIR="$d/d"
target/debug/urd --segment-size 65536 --lock-wait 10000 & pid=$!
```

1. With Python `socket.socket(socket.AF_UNIX)` connect two clients to `$d/s/urd.sock` and send the roadmap hello on each. On one socket watch and start with `args: ["--interval", "3600000"]`. On the other subscribe from 0 and leave it unread. To `$d/s/holders/<id>/in` send `b'x'*1048576 + b'\nexit 7\n'`. The watch reported code 7 and end 1048601. Concatenating `SELECT bytes FROM output ORDER BY offset` matched the tick and both echoes byte for byte.
2. `kill -TERM "$pid"; wait "$pid"`, restart with the same command and subscribe from 1048589. Decoded output: `echo exit 7\n`. Stop again, set `sqlite3 "$d/d/ur.db" 'PRAGMA user_version=2'` and run `target/debug/urd`. It exited 1 and logged the unknown version. Remove the temporary roots.
3. In a second fresh root, copy `crates/ur-hold/tests/fixtures/v1/fixture2` under `holders/`. After `urd` stores it, stop the daemon and recreate just `child` and `out-14` in `holders/.start-fixture2`. Restarting removed the partial directory and left exactly two chunks, 26 bytes, exit code 3.
4. In a fresh root, start and stop four groups of eight holders using Python `ThreadPoolExecutor(max_workers=8)`, one client per request. Each watch snapshot matched `SELECT id FROM holders ORDER BY seq`; all 32 exits reported signal 15 and no directories remained.
5. Watch and subscribe from 16 clients while a ticker is quiet. `ps -M "$pid"` showed 6 threads before, 54 during and 6 after closing the clients without another tick.

## Follow-up work

- Linux was linted, not run. Neither `make install` nor `make test-spike` ran. Client integration belongs to task 5.
