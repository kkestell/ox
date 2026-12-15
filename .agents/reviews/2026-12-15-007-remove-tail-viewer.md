# Remove the tail viewer

## Scope and coverage

Reviewed the staged Task 2 change from `9f096d3` against [Milestone 1.5](../../docs/roadmap-1.5.md#2-remove-the-tail-viewer), the [plan](../plans/2026-12-15-007-remove-tail-viewer.md), the [work log](../work/2026-12-15-007-remove-tail-viewer.md), and `AGENTS.md`. Review fixes are tests only.

- The connection sends its watch after the handshake. After that the only request paths are the explicit Start and Stop handlers. No preview or offset state remains. `tail.rs` is gone. `ur-protocol`, `urd`, and `ur-hold` have no diff; the wire format and byte service remain for Task 3.
- Watch snapshots replace the rows wholesale; subsequent holder messages update by ID. Status renders directly, including Lost and exit code or signal. The command tracker is per connection and still handles acknowledgements arriving on either side of a status update. The real-daemon UI tests exercise Start, refused Stop, and Stop on both intended rows, including keyboard activation.
- Both reconnect scenarios leave the daemon down through a failed connection. The real daemon reports an offline code-7 exit for the original holder; the scripted peer sends a different list and checks the next explicit command, not merely the resulting UI. The unit test independently proves that an omitted row disappears. Closing the monitor leaves the survivor running.
- The registration approval test and both transport teardown tests are intact and pass. Both light and dark captures show the shorter rows with aligned controls and metadata. The keyboard paging and focus checks still exercise a viewport short enough to scroll.

Gaps: No install, uninstall, signed upgrade, `setsid` negative control, or real Login Items approval. The installed app and login agent were not touched. Linux was linted, not run. A real daemon cannot omit the old rows until Task 3; dropping rows is proved by the unit test and scripted peer. No claim about replay is based on the real daemon's status alone. I did not rerun the separate skipped-adoption target or every mutation from the implementation log.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Medium | Testing | Fixed | The first-request expectation agreed with a wrong client request |
| F2 | Medium | Testing | Fixed | The wire check missed subscriptions on terminal updates |
| F3 | Low | Testing | Fixed | The native check accepted disabled Stops before restart |

## F1. The first-request expectation agreed with a wrong client request

Medium · Testing · Fixed · `crates/ur/src/client/tests.rs:699`

### Evidence

The scripted test expected the same request builder the client used and sent a snapshot unconditionally. In scratch, making that builder send `ListClients` left the staged test green. The real daemon would not treat that request as a watch.

### Fix

Expect literal `WatchHolders` on both connections. The same mutation now fails on the first request.

## F2. The wire check missed subscriptions on terminal updates

Medium · Testing · Fixed · `crates/ur/src/client/tests.rs:724`

### Evidence

The scripted peer supplied an already-ended row in the snapshot and a new running row, but no transition from running to ended. A mutation that subscribed only when the watch delivered an exit passed the staged wire test. The test also stopped reading after each connection's last expected command.

### Fix

Drive the added row from Running to `Exited · code 7` with nonzero `stored` and no output. Continue requiring the clicked Stop as the next request. The mutation now puts `Subscribe { holder: "d", offset: 0 }` there and fails. Also half-close the first peer's replies and check both connections for trailing requests until they close, without a quiet-period deadline.

## F3. The native check accepted disabled Stops before restart

Low · Testing · Fixed · `crates/ur/src/client/tests/live.rs:129`

### Evidence

Before the outage the native test asserted status and geometry, not whether the controls were enabled. Disabling Stop whenever all rows were running passed the staged native target. The controls only reached an asserted enabled state after one holder exited.

### Fix

Assert visibility and enabled state for Start and each row's Stop before, during, and after the outage. The same mutation now fails before the first screenshot. Real command effects are still checked separately in the headless UI tests.

## Checks run

- `make lint` (including Linux Clippy), `make test` (63 passed, 5 ignored), and `make test-client-window` passed. Inspected all four final captures in `/tmp/ur-window-QFj779`: two running rows and enabled controls; retained status and disabled controls offline; code 7 for the original child 53064 after restart, with Stop disabled only on that row; dark minimum size with a visible Start focus ring and no clipping.
- `make test-load` passed before and after the review edits: 20 rounds of 40 suites in each run, no failures.
- In a scratch copy with its own Cargo target, the staged tests passed under each of the three faults. The fixed tests rejected all three. Ending retries after the first refused connection failed at `test hung: second connection`; removing the Start action failed at `test hung: first start`. After restoring the mutations, all eight ordinary client tests passed in scratch.

## Verdict

Ready to commit Task 2 with the three test gaps fixed. No production review changes or outstanding design decisions.
