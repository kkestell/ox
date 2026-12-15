# Prove adoption without reading the archive

## Scope and coverage

Reviewed the staged Task 1 change from `09e2ec7` against [Milestone 1.5](../../docs/roadmap-1.5.md), the [plan](../plans/2026-12-15-006-prove-adoption.md), [work log](../work/2026-12-15-006-prove-adoption.md), and `AGENTS.md`. No production code changed.

- The replacement watch checks both original pairs in its initial snapshot, takes the offline exit from that watch (in the snapshot if already drained), then takes the survivor's new code-7 exit from the same daemon after its handshake. A cached row alone cannot pass. The test waits for `out-0` removal before shutdown and checks both directories are gone at the end. The killed-daemon stale-socket test is unchanged.
- The skipped-adoption check starts the ticker before either build can have a row for it. Both runs use the same code to set roots, read the initial watch and verify the holder is running. Only the ordinary build should list it.
- The detached follower check observes the complete write on disk before reconnecting. With F2 fixed it also proves the marker crosses a real boundary, then reads its exact bytes from the saved offset.
- The signed path checks the loaded daemon and client, a new build and new processes, old live pairs, code 7 and Stop through the replacement watch, a new holder from the new build, and empty holder directories. The separate launchd test kills the loaded daemon and validates the new PID, build and mapped path against launchd; it does not wait for the window to reconnect. The retained `ur.db` existence check is not a query and is explicitly Task 3 cleanup.
- The twenty-restart test's exact replay, tick counts, WAL assertions and random kill schedule are gone. Stop on an adopted holder remains in the signed path and in the client restart tests. The direct holder and daemon tests still cover exit/loss, retained output, segment cleanup and exclusive socket ownership. I found no other required behavior that only the deleted scenario covered. The existing stalled-client coverage gap remains Task 3.

On the ordinary path, each signed case copies its recovery bundle, locks the fixture, verifies no user holders, uninstalls the ordinary build, uses private plists and roots, and verifies ordinary restoration and absence of the private daemon before dropping the fixture. After the first case restores, the second performs the same preflight against that ordinary installation, with a fresh root and its own recovery command. Panics in a scenario run the private holder fallback and attempt restoration; a restoration panic retains the recovery copy. Ctrl-C does not unwind the fixture; the printed command is still needed. F4 limits the guarantee when an installer hangs.

Gaps: No signed install, launchd restart or real interruption/recovery was run; the installed app and login agent were not touched. Linux was linted, not run. The work log records the original pre-edit skipped-adoption run and all five missing-name target mutations; I checked the common runner independently, not all five mutations again.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Medium | Test safety | Fixed | The second live test can run after the first fails to restore |
| F2 | Medium | Testing | Fixed | The detached marker check can pass without segment rotation |
| F3 | Medium | Testing | Fixed | The `setsid` control races process-group teardown |
| F4 | Medium | Recovery | Open, inherited | A timed-out installer can outlive the start of restoration |

## F1. The second live test can run after the first fails to restore

Medium · Test safety · Fixed · `scripts/test-named.sh:20`

### Evidence

`--test-threads=1` serialized one libtest process but did not stop it on a failure. With two harmless ignored tests, the first panicked with `restoration failed` and the second still ran. The live fixture lock is per test, so the second live case could try another installation after a failed restoration if its preflight accepted the remaining ordinary state.

### Fix

Keep preflight for every name before running anything. Run one exact name per invocation under `set -e`. A missing second name now still prevents the first run, and a failing first run prevents the second.

## F2. The detached marker check can pass without segment rotation

Medium · Testing · Fixed · `crates/ur-hold/tests/holder.rs:244`

### Evidence

The staged test summed segment lengths and compared follower output. Neither assertion requires a second file. In scratch I disabled forwarding `--segment-size` to `ur-hold`; the test passed on one segment. A broken reader crossing a boundary is a different mutation.

### Fix

After observing the full detached write, require `out-16`, the boundary between the saved offset and end of the marker. The same mutation now fails at that assertion; the original build passes.

## F3. The `setsid` control races process-group teardown

Medium · Testing · Fixed · `crates/ur/tests/upgrade.rs:93`

### Evidence

The staged path waited for all four originals to die only if its first post-install PID probe found at least one already gone. If all were still visible on that probe, it proceeded to write to and stop the originals before group teardown. In a scratch stand-in that completed the daemon replacement before tearing down the old group, the staged test sent input to the faulty seed and failed with `the faulty seed survived the real upgrade`. The fixed control passed against the same stand-in.

### Fix

Use the same first install and replacement for both seed kinds. For the faulty seed verify that all four processes share the old daemon's group before replacement, and after the successful replacement wait for all four to disappear before any probe or fallback killing. The ordinary path requires all originals alive before probing, and fails immediately if any is missing rather than waiting for the healthy remainder to disappear. Scenario failures are diagnosed before restoration.

## F4. A timed-out installer can outlive the start of restoration

Medium · Recovery · Open, inherited · `crates/ur/tests/upgrade/install.rs:50`

### Evidence

`capture` kills and reaps only its direct child on timeout. `make install` starts the bundle's installer; the installer starts the installed `ur register`. Either descendant can still change the bundle or agent after the test starts restoring the recovery copy. A harmless private subprocess reproduced the underlying condition: after its parent was killed and reaped, the grandchild wrote a file. I did not induce a timeout on the real installation.

### Disposition

Unchanged from the base. Select a cancellation strategy before hardening the live fixture: timeout must quiesce the installer tree before recovery, without making Ctrl-C leave an isolated installer running. Killing a fresh process group on timeout alone would not preserve the existing terminal interrupt behavior. Do not interpret passing stand-in or signed happy-path runs as proof of cancellation safety.

## Checks run

- `make lint` (including Linux Clippy), `make test` (63 passed, 5 ignored), `make test-skip-adoption`, and `make test-client-window` passed. Inspected `/tmp/ur-window-BWWxiP` screenshots: two running holders, disabled controls while offline, and restored controls with code 7 on the intended row after reconnecting.
- `make test-load`: 20 rounds, 40 suites each, no failures.
- In a scratch copy with a separate Cargo target: the rotation mutation described in F2, adoption disabled for the replacement and independent-ticker tests, and a harmless Cargo fixture for missing names and failure of the first exact test.
- With a scratch stand-in for installation, the fixed normal scenario and delayed group teardown passed. Without the `setsid` fault, the control rejected a process outside the old daemon's group. With adoption disabled in the replacement, the normal scenario hung reading the code-7 watch update.

## Verdict

Ready to commit the Task 1 test changes with F1–F3 fixed. The signed gates and actual recovery are not verified. F4 is a separate live-fixture safety issue, not evidence against adoption.
