# Remove the tail viewer

## Plan

`.agents/plans/2026-12-15-007-remove-tail-viewer.md`

## Summary

The client no longer subscribes to output. Each connection sends one `WatchHolders`; after that it sends only the Start and Stop the user clicks. `tail.rs` is gone, rows are plain `HolderInfo`, and each row shows the holder ID, status, Stop, and a muted line `PID {pid} · child {child} · {build}`. `ur-protocol`, `urd` and `ur-hold` are unchanged. The diff deletes more than it adds.

## Decisions

- Rows are `HolderInfo`, not a wrapper. `Watch::snapshot` replaces the rows wholesale and returns only the new `Watch`. A holder added on the watch is appended without a request. An `Output` reply now falls into "unexpected response from urd".
- The window's row keeps ID, status and Stop on one line and puts the PIDs and build below it, where the tail was. The parent's brief asked for holder ID, PIDs, build and status. The PIDs are what show that the same pair survived a restart.
- Copy: "No holders." and "Showing last known status." replace the two strings that mentioned output.
- The gate needs a request count that `urd` cannot report, so a new headless test runs the real window against a scripted socket that performs the handshake and records requests (`Scripted` in `client/tests.rs`). The test expects `WatchHolders` directly, not through the client's request builder, then checks the next request after snapshot, addition and terminal update is the clicked Stop. It also checks for trailing requests through EOF on both connections.
- The real-`urd` tests keep their scenarios with status checks instead of output. Two quiet tickers replace the shell script that split a UTF-8 character. The ticker's `exit 7` input, sent while `urd` is down, makes the replacement's list visibly differ from the retained one. The adoption helper accepts the exited holder either already exited in the snapshot or running and then exited on the same watch, as in Task 1's daemon test.
- Rows are now one line plus details, so fixed window heights no longer force scrolling. `Monitor::fit` scrolls to the top and sizes the window from the first row's measured height: 1.5 rows for the keyboard paging check, 0.9 rows for the revealed start and the focused row that leaves the list.
- `make test-client-window` no longer checks that `end` scrolls at the minimum window size. Two short rows fit there, so nothing scrolls. The headless layout check still covers Home, End, Page Up and Page Down. The live test checks Start and both per-row Stops before, during and after the outage: enabled before, disabled offline, and enabled on reconnect except Stop on the exited row.
- `HolderInfo::stored` remains in the protocol until Task 3. The client ignores it. The tests use the shared `assert_exit`, which doesn't compare the final offset.

## Gate

| Gate item | Test | Result |
| --- | --- | --- |
| one watch, no output requests, several holders | `window_sends_one_watch_and_only_the_commands_clicked` | three holders in the snapshot and one added and then exited on the watch; the next request is the clicked Stop |
| Start and Stop affect the intended holder | same, and `window_watches_holders_and_controls_the_right_ticker` | `StopHolder { b }` and `StartHolder` on the wire; real tickers stop by row |
| an ended status needs no trailing bytes | same, holders `c` and `d` | `Exited · code 7` from the snapshot and a later update with `stored: 64` and no output sent; Stop disabled on `c` |
| `urd` down through a failed connection, then restarted; replacement's list; no repeated commands | `window_sends_…` (scripted) and `window_follows_a_replacement_urd` (real) | scripted: unanswered Stop and Start, closed connection, refused attempt, new daemon gets the watch then the next click with ID 2; only `b` and `e` remain. Real: `Can’t connect to urd. Retrying.`, a child exits during the outage, the window shows `Exited · code 7` with the original PIDs; a Stop lost with a killed daemon isn't resent |
| a unit test: a new snapshot drops rows it doesn't contain | `watch::tests::a_snapshot_replaces_every_row` | passes |
| `make test-client-window` shows status and controls before and after the restart | `macos_window_continues_across_a_restart` | see below |
| registration and transport tests kept | `window_shows_approval_instead_of_a_registration_error`, `transport::tests::*` | unchanged, pass |

## Behavior removed

In `/tmp/ur-mut`, a copy with its own target directory, one change at a time by a script that restores the pristine source afterward (`diff -r` clean at the end). All eight client tests passed there first.

| Removed or broken | Test | Failure |
| --- | --- | --- |
| subscribe to each snapshot row | `window_sends_…` | first request after the watch was `Subscribe { a }`, not `StopHolder { b }` |
| same | `window_follows_a_replacement_urd` | hung: the `Output` reply is unexpected, so the client reconnects forever |
| subscribe to a row added on the watch | `window_sends_…` | `Subscribe { d }` before the Stop |
| same | `window_watches_…` | **passed**: the client drops the connection on `Output` and reconnects; only the scripted test catches this |
| a second `WatchHolders` per connection | `window_sends_…` | `WatchHolders` before the Stop |
| an ended status waits for its bytes (`Exited` shown as `Running` while `stored > 0`) | `window_sends_…` | row `c` not `Exited · code 7` |
| same | `window_watches_…` | hung waiting for B's exit |
| Stop sends the first row's ID | `window_sends_…` | `StopHolder { a }` instead of `b` |
| same | `window_watches_…` | the observer saw the other ticker stop |
| resend the last command after the next watch | `window_sends_…` | `StartHolder` (ID 3) before the clicked `StopHolder { e }` |
| same | `window_follows_…` | hung: the resent Stop's reply has an ID the new watch doesn't know, so the client reconnects forever |
| a snapshot keeps rows it doesn't contain | `a_snapshot_replaces_every_row` | rows `a` and `c` kept |
| same | `window_sends_…` | listed `a, b, c, d, e` instead of `b, e` |

## Checks run

On the implementation tree, before review:

- `make lint` passed, including Linux Clippy.
- `make test` passed: 63 passed, 5 ignored.
- `make test-client-window`: the first run failed on my new assertion, which compared an enabled control's `disabled` to `false`; the driver omits the field for an enabled control. After fixing the comparison it passed. Screenshots in `/tmp/ur-window-yUa85M/`:
  - `before.png`: two rows, each with ID, `Running`, `PID … · child … · dev` and an enabled Stop; Start enabled; `Ur dev` and `urd dev`.
  - `offline.png`: `Can’t connect to urd. Retrying.` in the warning color, `Showing last known status.`, both rows unchanged, Start and both Stops disabled, no `urd` build line.
  - `after.png`: `urd dev` back, Start enabled. `gfcl7dca` reads `Exited · code 7` with the same PIDs as before (18077/18078) and a disabled Stop; `bz3zdmyv` reads `Running` (18079/18080) with Stop enabled.
  - `minimum.png`: dark appearance at 640 × 400, focus ring on Start, the same rows and controls without clipping.
- `make test-load`: 20 rounds of 40 suites, no failures, in 2 min 55 s. Afterward no test `urd`, `ur-hold` or `ur-ticker` process was running.

Review strengthened the scripted and native assertions without changing production code. See the [review](../reviews/2026-12-15-007-remove-tail-viewer.md) for additional mutations and the final checks.

## Not checked

- `make install`, `make test-upgrade` and `make test-skip-setsid`: not run, as instructed. This change doesn't touch the installed tests or the daemon.
- Against real `urd`, the no-repeat check rests on the scripted test. The real restart test shows the lost Stop's holder still `Running` after the restart and stops it afterward through `urd`, but a resent stop that `urd` had not yet acted on could slip past that check. With the repeat mutation, the real test failed anyway, by a different route.
- The window can't yet drop a row in practice: the daemon's database keeps every row until Task 3. Dropping rows is shown only with the scripted daemon and the unit test.
- Linux was linted, not run.
