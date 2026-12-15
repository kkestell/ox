# Prove adoption without reading the archive

## Plan

`.agents/plans/2026-12-15-006-prove-adoption.md`

## Summary

The restart, skipped-adoption and installed checks no longer read SQLite, subscribe or count ticks. They pass against unchanged production code. The installed tests compile and their scenario passed against stand-in daemons, but **no live install was run**: that needs the user's permission.

## Decisions

- `scripts/test-named.sh` looks for names with `--list` before running anything, instead of counting results afterward. A missing name therefore can't reach an install. It was in place, and the old control passed through it, before any test was renamed.
- `make test-upgrade` names two tests, which share the installed app. After preflight, the script runs each in a separate Cargo invocation and stops at the first failure. `launchd_restarts_a_killed_urd` installs and restores on its own.
- The ignored skipped-adoption test runs the same helper against both builds, so the target shows the difference by itself. It now also builds the ordinary `urd` and `ur-hold`.
- The old scenario was the only check that `urd` removes drained segments. That behavior stays, so the replacement test uses 64-byte segments and waits for the survivor's `out-0` to go before the replacement. The rest of Task 3's segment gate is left to Task 3.
- Removed `UR_SEED_RUSTFLAGS`. `make test-skip-setsid` checks group membership before replacement, then waits for the successful replacement to end all four original processes before fallback cleanup. Only the ordinary path sends input to the originals. `docs/roadmap.md` still mentions the old flag, as a record.
- The launchd check no longer requires the window to reconnect. The client tests cover reconnecting.
- `install.rs` still expects `ur.db` after an install, and other daemon tests still query it. Task 3 removes both.

## Coverage that went with the old scenario

Nothing now checks these across restarts: contiguous stored output, a subscription resumed from the last received byte, `SIGKILL` at random moments, and the database closing without a WAL file. Tasks 2 and 3 delete the first two and the last. `urd_serves_over_a_socket_left_by_a_killed_urd` still covers the killed daemon's socket, and the client tests still resume tails across one restart until Task 2.

## Checks run

- Old `make test-skip-adoption` at `09e2ec7`, before any edit: passed in 10.5 s. Passed again through `scripts/test-named.sh` under its old name.
- Before review: `make lint` passed, including Linux Clippy. `make test` passed: 63 passed, 5 ignored. `make test-skip-adoption` passed in 0.4 s.
- `make test-client-window` passed. Inspected `before.png` and `end.png`: both rows, their tails and Stop, then `Exited · code 7` with Stop disabled.
- `make test-load`: 20 rounds of 40 suites, no failures, in 2 min 58 s. No test process was left. It left three temporary directories holding only an exit record. Five like them, dated before this change, were already in `/tmp`. Probably a killed holder writes its record while the test removes its directory.

## Behavior removed

In a scratch copy with its own target directory and a 10 s hang deadline, one change at a time. Each test passed there first and failed with the change:

| Removed or broken | Test | Failure |
| --- | --- | --- |
| adoption | `replacement_urd_adopts_a_live_and_an_exited_holder` | hung waiting for the offline exit |
| adoption | `urd_lists_a_ticker_it_did_not_start` | ticker not listed |
| draining an adopted holder | replacement | hung waiting for the offline exit |
| adopted row's holder PID | replacement | PIDs differ |
| listed row's child PID | `urd_lists_…` | PIDs differ |
| exit code | replacement | `Code(0)` |
| exit sent to the watch | replacement | hung waiting for the exit |
| removing finished directories | replacement | directory left |
| removing drained segments | replacement | `out-0` stayed |
| keeping output without a follower | `output_written_without_a_follower_…` | hung waiting for the marker |
| following from the given offset | `output_written_…` | read `tick 1` again |
| following across a segment boundary | `output_written_…` | early EOF |
| rotating at the requested segment size (review) | `output_written_…` | the marker did not cross the segment boundary at 16 |
| starting the ticker in the daemon's root | `urd_lists_…` | ticker not listed |
| the effect of `ur_skip_adoption` | `make test-skip-adoption` | the skipping build listed the ticker |

## `make` targets

In the scratch copy, with `Fixture::prepare` changed to panic before touching anything and `make -o bundle` to skip the signed build. Renamed one test at a time, including each of the two that `test-upgrade` names. All five runs exited 2 with `no ignored test named …` and ran no test. With the names restored, the initial runner attempted both `test-upgrade` tests and the `test-skip-setsid` test; each stopped at that panic. After review, a failure in `test-upgrade`'s first test prevents the second from running. The [review](../reviews/2026-12-15-006-prove-adoption.md) records the final checks.

## Installed scenario without an install

Before review, in the scratch copy, replaced `upgrade/install.rs` with a stand-in that starts debug builds with distinct build IDs in private roots. Its replacement sends `SIGTERM`, then `SIGKILL` to the daemon's process group, as launchd does. It doesn't check signing, launchd, the mapped executables or the client.

| Builds | Test | Result |
| --- | --- | --- |
| healthy seed and replacement | `installed_upgrade_keeps_running_holders` | passed: the old pair ended with code 7 and signal 15, and a fresh holder had the new build ID |
| seed without `setsid` | `upgrade_detects_holders_without_setsid` | passed: all four processes were in the daemon's group and died |
| seed without `setsid` | `installed_upgrade_keeps_running_holders` | failed: `the upgrade ended the original holders` |
| healthy seed | `upgrade_detects_holders_without_setsid` | failed: `the faulty seed survived the real upgrade` |
| replacement skips adoption | `installed_upgrade_keeps_running_holders` | failed: hung waiting for code 7 on the watch |

The fourth row is a rerun. The first attempt still used the replacement from the fifth, because my script leaked a variable.

## Not checked

- `make test-upgrade` and `make test-skip-setsid`, live. Until they run, the changed `install.rs` code (`relaunch`), the mapped executables and the real `setsid` control are only compiled.
- Linux was linted, not run.

## Live gates, after review

Run with the user's permission from `cf098ae`, with no user holders and the ordinary build installed.

- `make test-upgrade`: `installed_upgrade_keeps_running_holders` passed. Seed `…220459.359307000Z`, replacement `…220503.573823000Z` (urd 10046). The original pairs 9892/9893 and 9898/9899 kept their PIDs. The first ended with code 7 through the new watch and the second with signal 15 through Stop. A fresh holder 10094/10095 had the new build. `launchd_restarts_a_killed_urd` passed. Both restored the ordinary build.
- `make test-skip-setsid`: `upgrade_detects_holders_without_setsid` passed. The faulty seed's pairs 10975/10976 and 10981/10982 ended with the replacement. The ordinary build was restored (urd 11180).
- Afterward only the ordinary `urd` and `ur` were running.
