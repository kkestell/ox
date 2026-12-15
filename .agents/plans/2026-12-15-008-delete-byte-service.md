# Delete the byte service and counter store

Task 3 of [Milestone 1.5](../../docs/roadmap-1.5.md). Tasks 1 and 2 removed every consumer of `Subscribe`, `Output` and SQLite.

## Protocol (`ur-protocol`)

- Remove `RequestBody::Subscribe`, `ResponseBody::Output`, the `base64_bytes` codec and the `base64` dependency.
- Remove `HolderInfo::stored` and `ExitRecord`. `HolderStatus::Exited { exit: ChildExit }` carries only the child's result: `{"status":"exited","exit":{"code":3}}`.
- `PROTOCOL` becomes 2. Update the wire examples (future version 3), the crate documentation and the mismatch test, which also refuses protocol 1.
- Keep `Paths::database()` and the data directory: they are standard paths, and the tests need the path to prove nothing is created there.

## Daemon (`urd`)

- Delete `store.rs`, `rusqlite` and the store from `main.rs`. Shutdown just returns after the signal.
- `Holders` keeps the in-memory list, its version counter, `changed` and `wake` for the status watch. Remove the `publication` mutex (database order), per-chunk `stored` updates and notifications, `subscribe`, `next_output` and `close`.
- `adopt` tracks each published directory and resolves pending starts. The loop that marked stored rows without directories as lost goes: every row now comes from a directory.
- `track` pushes a new running entry under the list lock and starts one drain. Remove the branch that deleted the directory of a listed ended holder; a listed ID is rejected without touching its directory. `start` keeps excluding listed IDs.
- Drain: follow from the first retained position, discard bytes, remove closed segments after each read. On EOF read the status, remove the directory, then announce the exit. On any error, log it and keep the directory; if the holder's lock is free report Lost, otherwise leave the row running.
- `server.rs`: remove the `Subscribe` arm and `Client::output`.

## Holder (`ur-hold`)

- Add `Holder::first_retained()`: the start of the oldest segment. `urd` does not parse segment names.
- Add `Holder::is_running()`: the lock probe alone, so a malformed exit record can still be classified by its lock. `status()` uses it. The input path is untouched.

## Client (`ur`)

- The window formats `HolderStatus::Exited { exit }` directly. Remove `stored` and `ExitRecord` from tests and fixtures.
- `window_follows_a_replacement_urd`: after the final restart, the row of the holder that exited is gone.
- Installed fixture: `observe` asserts the private data root has no `ur.db` instead of requiring one. Keep the check that the fresh root starts without one.

## Tests (`crates/urd/tests`)

- Remove the SQL helpers and `rusqlite` dev use. Delete `startup_reconciles_missing_and_already_stored_directories` (it inserted SQL rows to test SQLite reconciliation).
- `fixture_holder_is_adopted_as_exited`: also adopt a fixture with a free lock and a malformed `exit`. The watch reports it Lost and its directory stays. The unknown-version directory stays and is never listed. The healthy fixture exits and is removed.
- `killed_holder_is_stored_as_lost` → `killed_holder_is_reported_lost`: watch-only.
- `requests_for_a_missing_holder_get_an_error`: drop the subscribe cases; the stopped holder leaves no directory.
- Replacement test: the first daemon runs on fresh roots and leaves the data root empty. A sentinel `ur.db` is written before the second daemon and is unchanged at the end, with nothing beside it. After the restart, wait for a segment that was retained at restart to disappear, then read the current retained output through `Holder::follow`.
- New `stalled_client_does_not_block_others`: one client writes `list_clients` requests without reading until its socket write would block; another starts and stops a holder and sees the exit on its watch.
- Daemon mismatch test also sends protocol 1.

## Gate evidence (mutations, in a scratch copy with its own target dir)

| Gate | Mutation | Expected failure |
| --- | --- | --- |
| No database, sentinel unchanged | `urd` creates `ur.db` at startup | replacement test |
| Adoption without `out-0` | drain starts at offset 0 | replacement test hangs |
| Closed segments keep disappearing | drop `remove_closed_segments` in drain | replacement test hangs |
| Exit vs loss, stopped child leaves no dir | report every end as Lost; skip `remove` | replacement / killed / requests tests |
| Window drops ended row | client merges a snapshot into its rows | `window_follows_a_replacement_urd` |
| Unopenable dir stays, malformed exit Lost and kept | failed drain removes the dir; failed drain leaves the row running | fixture test |
| Stalled client | hold the client registry lock while sending a reply | stalled-client test hangs |

Then `make lint`, `make test`, `make test-skip-adoption`, `make test-client-window` (inspect screenshots), `make test-load`.
