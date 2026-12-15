# Delete the byte service and counter store

## Scope and coverage

Reviewed the staged Task 3 change from `4bbeea3` against the [Milestone 1.5 roadmap and decisions](../../docs/roadmap-1.5.md), the [pressure test](roadmap-1.5-pressure-test.md), the [plan](../plans/2026-12-15-008-delete-byte-service.md), the [work log](../work/2026-12-15-008-delete-byte-service.md), and `AGENTS.md`.

- The holder's lock and atomic rename still publish the directory. Startup still enumerates published holders and resolves pending starts, and the list mutex serializes duplicate detection, insertion and watch versions. A drain is attached only after insertion; `start_excluding` still rejects listed IDs and `track` never deletes a duplicate's directory. The removed mutex ordered database inserts, not directory publication.
- A drain starts at the oldest retained offset and deletes only closed, consumed segments. After a complete terminal read, normal cleanup unpublishes the directory before the watch can report the end. Holder loss is inferred from the lock and record, not saved PIDs. A failed read keeps the directory. A real holder with an intentionally unreadable segment listing stayed Running after the drain failed and responded to Stop through `urd`; its directory and terminal record stayed on disk.
- Status changes still notify under the list mutex; disconnect still sets the closed flag, shuts down the stream outside the write mutex, and synchronizes the condition-variable wake with the wait. Client registry and holder list locks are released before socket writes. Daemon shutdown no longer waits for the removed store, and the accept thread retains the daemon lock until exit. The stalled-client gate caught an independently introduced registry lock held across its blocked write.
- No active SQLite dependency, byte subscription worker, direct base64 dependency, old wire offset, or SQL test helper remains. The remaining size and lock-wait flags have active tests. The standard data path and its permissions remain, while protocol 2 refuses protocol 1. The replacement test uses private roots and checks both a fresh empty data directory and a byte-identical sentinel.

Gaps: no install, uninstall, signed upgrade, launchd replacement/restart or `setsid` control; the installed app and its data were not touched. Linux was linted, not run. The native test captures one replacement; removing the ended row on a later replacement is covered by the headless test. No injected lock-probe failure or forced random ID collision. I did not rerun every control listed in the work log.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Medium | Correctness | Fixed | A contradictory exit offset could erase unread output |
| F2 | Medium | Testing | Fixed | The retained-segment probe raced segment retirement |

## F1. A contradictory exit offset could erase unread output

Medium · Correctness · Fixed · `crates/urd/src/holders.rs:230`

### Evidence

SQLite's final update required the persisted position to equal the recorded end. `Follower::read` can return EOF when its starting position is already past the end. In scratch, a free-lock fixture with `out-14` as its first retained segment and a valid `code 3\nend 13\n` record was announced Exited instead of Lost. The staged drain accepted EOF without reading and ran directory removal.

### Fix

Require the follower position to equal the recorded end before returning Exited. A mismatch takes the failed-drain path, which logs, keeps the directory and reports Lost for the free lock. The fixture now checks status, retained output and diagnostics. No new store or holder-format change.

## F2. The retained-segment probe raced segment retirement

Medium · Testing · Fixed · `crates/urd/tests/holders.rs:211`

### Evidence

The old test retried `follow` but unwrapped the first `read`. The follower only opens its output segment on that first read, and `urd` can retire the chosen segment in the meantime. I forced that legal ordering in scratch by waiting for retirement after `follow` returned; `read` failed with `NotFound` against correct production code.

### Fix

Drive the two rotations with ticker input instead of periodic ticks. Wait for a segment retained through restart to be removed, then follow the now-current segment and check its known tail without any concurrent rotation. The direct holder test separately rejects changing cleanup to delete the latest segment when fully read.

## Policy left unchanged

The roadmap specifies the order for successful cleanup and the status for a **reader** error, not what to do if a complete drain is followed by an unpublish error. I blocked the cleanup rename in private roots: `urd` logged it and announced the verified exit with the original directory still published. This was already the code's policy at `4bbeea3`. Changing it would require choosing between reporting a known exit despite failed cleanup or withholding it and deciding when, if ever, to retry. No new cleanup policy was added.

## Checks run

- `make lint` including Linux Clippy, `make test`, `make test-skip-adoption`, and `make test-client-window` passed. Inspected all four captures in `/tmp/ur-window-xoRHbf`: both rows Running with controls enabled; both rows retained with controls disabled offline; the original child 18483 Exited with code 7 and its Stop disabled; the surviving row still Running with its Stop enabled; dark minimum size aligned, with visible Start focus and no clipping.
- `make test-load` passed before and after the review edits: 20 rounds of 40 suites in each run, no failures.
- Scratch controls used their own Cargo target. The wrong terminal offset failed the regression test on the staged daemon and passed with F1 applied. Forcing retirement after `follow` broke the old test as described above. Deleting the fully read current segment failed the direct holder test (`out-64` disappeared); holding the registry across stalled writes hung at the next client's welcome. No controls ran against an installed build.

## Verdict

Ready to commit Task 3 with both review fixes. The inherited cleanup-error policy is documented separately from failed-drain handling.
