# Task 5: what to take from the GPUI Kit spike

Copy the window bootstrap, foreground event loop and test harness. Borrow the
thread split, not the socket implementation. The spike exits on initial connect
failure and stays offline after disconnect (`src/main.rs:48–55,160–179`;
`FINDINGS.md:27,100`). Task 5 needs a live window across both failures.

Spike paths below are relative to
`/Users/kyle/.local/share/ox/worktrees/Zx8qyKqrPEQ/spike/gpui/`.
`crates/`, `docs/` and `AGENTS.md` refer to Ur. Source inspection only; no
build, test, driver run or verification against a newer Kit release.

## Crate and window

- **Copy** the feature split: normal dependencies `gpui-kit = "1"` and
  `async-channel = "2"`; dev-dependency `gpui-kit` at the same version with
  `features = ["test-support"]`; package feature `driver = ["gpui-kit/driver"]`.
  The spike locked Kit 1.0.0. Plain tails don't need its `tree-sitter-rust`.
  Don't copy the standalone dev profile into a workspace member
  (`Cargo.toml:7–21`, `Cargo.lock:2789–2790`).
- **Copy** `application().with_assets(...).run(...)`, `gpui_kit::init(cx)`
  before any view, `cx.on_window_closed(|cx, _| cx.quit()).detach()` for the
  single window, and `gpui_kit::open_window(..., |window, cx| cx.new(...))`
  with `.detach_and_log_err(cx)`. Platform bounds are logical pixels. Leave
  the demo branch and pre-window socket connection behind (`src/main.rs:48–82`).
- **Gotcha:** a named icon can compile and its button can be clickable while
  the glyph is absent. Default `assets::Assets` embeds a subset. If using
  `CircleStop`, copy the `AllAssets` registration and the test that loads the
  actual icon path and parses its SVG (`src/main.rs:10,30,56–57`,
  `src/tests.rs:15–22`, `FINDINGS.md:88`).

## Blocking socket → window

- **Borrow the split** (`src/rpc.rs:125–166`): UI sends commands through
  `std::sync::mpsc` to one blocking writer. A dedicated blocking reader sends
  decoded results in wire order via `async_channel::Sender::send_blocking`.
  Neither occupies GPUI's shared worker pool. Writer exit shuts down both
  socket directions to wake the reader. Reader errors travel as values; EOF
  drops the sender. Both queues are unbounded, not proof of backpressure
  (`FINDINGS.md:100`). Plan how to stop blocked workers on close/replacement.
- **Don't copy** `try_clone` plus raw `lines()` and `writeln!`
  (`src/rpc.rs:141–165`). Ur already owns bounded framing and the handshake
  (`crates/ur-protocol/src/frame.rs:13–29`, `connection.rs:11–86`).
  `Connection::urd()` supplies the welcome. `send` and `receive` both need
  `&mut self`; after handshake, reads can block forever. A mutex held across
  `receive` would stall Start/Stop. Plan a writer split inside `ur-protocol`
  that preserves the original buffered reader, including any read-ahead.
- **Copy** the retained `Task<()>` and `cx.spawn_in(window, async move |this, cx| …)`
  loop. Await `events.recv()`, apply each event through `this.update_in(cx, …)`
  on the window thread, return if the weak entity/window is gone, and call
  `cx.notify()` after visible changes (`src/main.rs:113–123,151–180,270`).
  No second async runtime (`FINDINGS.md:100`).
- **Replace** the terminal offline branch (`src/main.rs:160–179`). Connect and
  retry off the UI thread, including on first launch. On a fresh welcome,
  renew the holder watch and subscriptions. Keep each holder's byte position
  after its last displayed newline across connections; discard the unfinished
  suffix before replay from that position. Don't use the latest chunk end or
  daemon's stored offset as the display cursor (`docs/roadmap.md:209–217,402–417`).

## Headless gate

- **Copy** `src/tests.rs:3–7,24–32,41–53`: import `AppContext` and the Kit
  test extension traits, use `#[gpui_kit::test] async fn …(cx: &mut TestAppContext)`,
  call `cx.update(gpui_kit::init)`, then await `cx.update(|cx| gpui_kit::open_window(…))`
  for `(handle, view)` with explicit bounds and the production constructor.
- **Copy** `cx.update_window(handle, …)`, `window.render_frame(cx)`,
  `find_by_label(...).visible()` and `window.within(row).click(control, cx)`
  to exercise repeated controls on the right holder (`src/tests.rs:69–74,86–90,155–166`).
  The driver sees accessibility properties, not all painted text. Give rows
  accessible labels and test support. Verify APIs against the selected version:
  even `Sidebar::new` differed from its docs in 1.0.0 (`FINDINGS.md:116`).
- **Don't copy the fake peer** (`src/tests.rs:44–69`). `run_until_parked()`
  drains ready GPUI work, not a real daemon or OS thread. Wait for observable
  conditions (compare `cx.wait_for`, `src/tests.rs:122–132`), not sleeps or
  the spike's one-second deadline. Ur requires ≥10 s hang guards and a failure
  saying the test hung (`AGENTS.md`, Verification). Use a real temporary `urd`,
  verify control effects through daemon reports, observe a failed retry before
  restarting, and check each resumed tail for gaps and duplicates
  (`docs/roadmap.md:410–417`).

## Real macOS window

- **Adapt** `FINDINGS.md:94–95,107–110` and `capture.py:10–24,35–54`.
  Run a fresh build-directory `urd` and point `ur` at the same isolated state.
  Launch the debug client from Ur's root:

  ```sh
  GPUI_KIT_DRIVER=stdin GPUI_KIT_DRIVER_SIZE=1100x780 cargo run -p ur --features driver
  ```

  Send one line at a time; read one JSON reply, check `ok`, inspect visible
  `elements`, and wait for the intended state before each capture. Example:

  ```text
  find role:button
  appearance dark
  frame
  screenshot '/tmp/ur-before.png'
  ```

- **Keep that window open** while stopping and restarting `urd`. Check the
  disconnected state and continuing lines, capture again under another name,
  then `quit`. Read the PNGs; a successful selector is not visual proof
  (`FINDINGS.md:88,91`). Borrow the script's command helper, not its synthetic
  launch or five-second deadline (`capture.py:10–34`; `docs/roadmap.md:415–417`).
