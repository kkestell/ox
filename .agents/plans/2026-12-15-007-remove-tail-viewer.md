# Remove the tail viewer (Milestone 1.5, task 2)

## Goal

[Task 2](../../docs/roadmap-1.5.md#2-remove-the-tail-viewer): the client stops subscribing to output. It sends one `WatchHolders` per connection, then only the Start and Stop the user asks for. Each row shows the holder ID, holder and child PIDs, build, status and Stop. `ur-protocol`, `urd` and `ur-hold` don't change.

## Related code

- `crates/ur/src/client/tail.rs`: the bounded line preview and resume offset. Deleted.
- `crates/ur/src/client/watch.rs`: `Row { info, tail }`, the `outputs` subscription map, `subscribe`, the `Output` branch, `Row::finished` (an ended row waits for its bytes), and `snapshot`, which carries tails across connections and returns one `Subscribe` per row.
- `crates/ur/src/client.rs`: `disconnected` rewinds tails; `receive` sends the subscriptions from a snapshot and from each added row.
- `crates/ur/src/client/window.rs`: the five-line tail slot, its placeholder text, and copy that mentions output.
- `crates/ur/src/client/tests.rs` and `tests/live.rs`: a shell script that splits a UTF-8 character, exact replay strings, tick sequences, line bounds in the layout check, and `final_preview`, which subscribes to compute the expected display.

## Steps

1. `watch.rs`: rows are `HolderInfo`. `Watch::snapshot(rows, holders)` replaces `rows` with `holders` and returns only the new `Watch`. A new holder on the watch is appended without a request. Any `Output` reply is an unexpected response. Unit tests: a snapshot drops rows it doesn't contain; start, stop, refusals and the late acknowledgement work as before without subscriptions.
2. `client.rs`: drop `mod tail`, the rewind on disconnect and the subscription sends.
3. `window.rs`: replace the tail slot with one muted line, `PID {pid} · child {child} · {build}`, under the ID, status and Stop. Copy: "No holders." and "Showing last known status."
4. Tests:
   - New headless test against a scripted socket that performs the handshake and records every request. Several holders in the snapshot, one more on the watch, one ended with a nonzero `stored` and no output. The first request is the watch; the next ones are exactly the clicked Stop and Start, for the intended holder. Then the scripted daemon closes and its socket is removed, so the next attempt fails. A second scripted daemon gets a watch first, then exactly the next clicked command: nothing is repeated. Its snapshot drops rows, and the window shows only its list.
   - The real-`urd` tests keep their scenarios with status checks instead of output: Start and Stop on real tickers, a refused stop, a restart after a failed attempt with an exit during the outage, and a stop lost with a killed daemon. Two tickers replace the shell script. `final_preview`, `wait_for_ticks` and the line bounds go.
   - `live.rs` follows the same scenario and checks status, details and controls before, during and after the restart.

## Checks

- Narrow: `cargo test -p ur --bin ur client::`.
- Each gate test fails with its behavior removed, in a scratch copy with its own target directory.
- Final: `make lint`, `make test`, `make test-client-window` (inspect the screenshots), `make test-load`.
