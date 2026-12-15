# Delete the byte service and counter store: work log

Plan: [2026-12-15-008-delete-byte-service](../plans/2026-12-15-008-delete-byte-service.md). Task 3 of [Milestone 1.5](../../docs/roadmap-1.5.md). Code and manifests after review: +306 −715 lines; `Cargo.lock` drops `rusqlite`, `libsqlite3-sys` and three of their dependencies.

## Changes

- **Protocol 2.** `Subscribe`, `Output`, the base64 codec, `HolderInfo::stored` and the protocol's `ExitRecord` are gone. An exit is `{"status":"exited","exit":{"code":3}}`. Wire examples moved to 2 (future 3). The daemon's mismatch test refuses protocol 1 and protocol 3.
- **`urd`.** `store.rs`, `rusqlite` (both target entries) and the workspace `rusqlite` and `base64` entries are removed. `main` returns after the shutdown signal. `Holders` keeps the list, version counter, `changed` and `wake` for the watch; the `publication` mutex, per-chunk notifications, `subscribe`, `next_output` and `close` are gone. `adopt` no longer reconciles stored rows.
- **`track`.** Builds the running entry from the directory and pushes it under the list lock. The branch that deleted the directory of a listed ended holder is gone; a listed ID is now an error that leaves the directory alone. `start` still excludes listed IDs.
- **Drain.** `discard_output` follows from `Holder::first_retained()`, discards bytes and removes closed segments after each read, then reads the status. For an exit, the drained position must match the recorded end. After a complete drain, attempt directory removal before announcing the end; a cleanup error is logged separately. On a drain error, log it, keep the directory, and report Lost only if `Holder::is_running()` says the lock is free; a held lock leaves the row running; a failed probe is logged and leaves the row as is.
- **`ur-hold`.** Two read-only additions: `first_retained()` (start of the oldest segment, so `urd` doesn't parse names) and `is_running()` (the lock probe alone; `status()` now uses it). A malformed `exit` makes `status()` fail, so the failed-drain rule needs the lock probe by itself. `status()` no longer holds the shared lock while reading `exit`; only the holder ever takes the lock exclusively, and it never does so again after releasing it, so a free lock still means the record is final. Input path untouched.
- **Client.** The window formats `Exited { exit }` directly. Test fixtures drop `stored` and `ExitRecord`. `window_follows_a_replacement_urd` asserts that after the final restart only B's row is listed.
- **Installed fixture.** `observe` asserts the private data root has no `ur.db` (it required one). The fresh-root check in `first_install` stays. Compiles; not run (see below).
- **Kept.** `Paths::data()`, `Paths::database()` and the 0700 data directory, as standard paths; `--segment-size` (the segment gate uses it).

## Tests

`crates/urd/tests/holders.rs` no longer uses SQL or `Subscribe`.

- `only_a_complete_read_removes_an_adopted_directory` (was `fixture_holder_is_adopted_as_exited`): healthy fixture exits and is removed; unknown-version fixture stays on disk and out of the list; fixtures with a free lock and a malformed `exit` or an end before the first retained byte are reported Lost and kept on disk; the errors are logged. Then the test removes the three leftover fixtures (their recorded PIDs are fake, so `KillHolders` must not see them) and starts and stops a live holder.
- `killed_holder_is_reported_lost` (was `killed_holder_is_stored_as_lost`): watch-only.
- `requests_for_a_missing_holder_get_an_error`: subscribe cases removed; the stopped holder leaves no directory.
- `replacement_urd_adopts_a_live_and_an_exited_holder`: the first daemon leaves the data root empty; a sentinel `ur.db` written before the second daemon is byte-identical at the end and alone in the data root; two explicit ticker inputs drive rotation. The segment retained across restart disappears after the second input, and the follower reads the exact tail from the final, unrotating segment.
- `stalled_client_does_not_block_others` (new): a client writes `list_clients` without reading until no byte is accepted between two probes, resuming partial lines so the daemon never sees a malformed request. Another client sees it still registered, starts a holder and stops it; the watch reports signal 15.
- `startup_reconciles_missing_and_already_stored_directories` deleted: it inserted SQL rows to test reconciliation of SQLite with directories, which no longer exists.

## Gate evidence

Mutations ran in `/tmp/ur-mut/src` (rsync copy, no `.git`) with `CARGO_TARGET_DIR=/tmp/ur-mut/target`, one at a time, each reverted after its run.

| Gate item | Mutation | Result |
| --- | --- | --- |
| No counter database appears | `urd` creates `ur.db` at startup | replacement test: data root not empty after the first daemon |
| Sentinel `ur.db` unchanged | `urd` appends a byte to an existing `ur.db` | replacement test: sentinel comparison fails |
| Adoption without `out-0` | drain follows from offset 0 | replacement test hangs: "removing a segment retained across the restart" |
| Closed segments keep disappearing | drain stops removing closed segments | replacement test hangs: "removing a drained segment" |
| Exit and loss distinct | every exit reported Lost | replacement test: `assert_exit` fails |
| A stopped child leaves no directory | drain skips `remove` | requests test: directory still exists |
| Window drops the ended row after a restart | client merges a snapshot instead of replacing | `window_follows_a_replacement_urd`: listed rows differ |
| Malformed `exit` keeps its directory | failed drain removes the directory after reporting | fixture test: `out-14` missing |
| Malformed `exit` reported Lost | failed drain with a free lock leaves the row running | fixture test hangs waiting for the change |
| Stalled client | registry lock held while sending `list_clients` replies | stalled test hangs at the next client's welcome |
| Protocol bump | `PROTOCOL` back to 1 | mismatch test: protocol 1 accepted |

The first version of the "keeps its directory" mutation removed the directory before the lock probe, so the test hung on the probe error instead of reaching the directory check. Moving the removal after the report made it fail at `assert!(malformed.join("out-14").exists())`.

Review controls ran in a separate scratch copy and Cargo target. Without the recorded-end equality check, `fixture5` was announced Exited instead of Lost. Forcing valid segment retirement between the old test's `follow` and `read` reproduced `NotFound`; the revised test avoids concurrent rotation in that interval. See the [review](../reviews/2026-12-15-008-delete-byte-service.md) for the final checks.

The unknown-version directory staying out of the list is existing behavior, checked by the fixture test's ID list; not separately mutated. The `track` branch removal has no test: without SQLite it is reachable only by an ID collision between two concurrent starts.

## Checks

- `make lint`: pass.
- `make test`: pass.
- `make test-skip-adoption`: pass (1 passed, the named test ran).
- `make test-client-window`: pass. Screenshots `/tmp/ur-window-nvthlo/{before,offline,after,minimum}.png` inspected: two Running rows with Stop enabled; offline notice with all controls disabled and rows retained; after the restart A shows "Exited · code 7" with Stop disabled and B Running; dark minimum size aligned.
- `make test-load`: pass, 20 rounds of 40 suites, 0 failures.

## Not checked

- `make test-upgrade` and `make test-skip-setsid` were not run (forbidden for this task; the installed build speaks protocol 1). The installed fixture's `ur.db` assertion compiles but has not run.
- The native window test does not restart a second time, so the dropped row is checked only in the headless window test.
- A failed lock probe after a failed drain (row left as is) has no test.
- No existing `ur.db` outside private test roots was opened or touched.
