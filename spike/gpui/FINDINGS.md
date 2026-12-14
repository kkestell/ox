# GPUI Kit for Ox: viable for a local conversation window

The Mac window kept up with a **39,488-byte Markdown reply at 50 fragments/s**: all **395** parsed revisions reached the display. Scrolling the 1,152-event history covered all 567 displayed rows in **2.37 s**. The expensive case was opening a large tool result, not having it in the history. A virtualized output viewport cut median time to display from **66 to 41 ms** for 36 KB and from **49 to 33 ms** for 1 MiB. This is not zero latency: a smoothly updating window can still show content several refreshes behind input.

The app uses stock GPUI Kit components. Only the **measurement build** needs a native bridge. The prototype does not change the daemon or implement pairing. The next human check is editing, scrolling and switching sessions with a real keyboard, IME and trackpad.

## Run

Start the isolated dev stack with `make run-dev` at the checkout root if it isn't already running. In another terminal:

```sh
cd spike/gpui
OX_DEV_SOCKET=../../.state/oxd.sock cargo run --locked
```

There is no default socket. Select a session, type a prompt and press Enter. Shift-Enter inserts a newline. While a turn runs, Stop replaces Send. Click a tool or Reasoning to expand it. Drag the sidebar edge to resize it or use the toolbar toggle. Sending in a real session spends usage.

Other modes do not open a socket or send prompts:

```sh
cargo run --locked --release -- --fixture path/to/session-get-result.json
cargo run --locked -- --demo session   # also empty, stream, sidebar
```

The fixture is the `session/get` **result object** (`state`, `history`, etc.), not the RPC envelope. The two private inputs used here are gitignored in `fixtures/`. Keep them local. The synthetic scenes exercise the same view; they are not an interactive substitute for a daemon.

The live app lists sessions at launch; create one in the dev web client first. State, parking and labels update, not workspace or session membership. Switching discards drafts. A dropped connection needs a restart. There is no approval UI, creation, settings, nesting, image/file viewer, remote transport or client persistence.

## Performance: real Metal presentation

One release run per case on an Apple M4, macOS 27.2.1, GPUI Kit/Component 1.0.0, GPUI 0.3.0. Active 1100×780 window, 2× scale, observed 60 Hz. No debug driver. Timings are **milliseconds**, median / nearest-rank p95 / maximum. With 12 samples p95 is the maximum. These are observations, not limits.

| Work | Samples | To drawable acquisition | To first matching presentation |
| --- | ---: | ---: | ---: |
| Open 1,152 events, 567 rows, 2,065-byte reply | 12 | 12.78 / 18.47 / 18.47 | 32.78 / 49.47 / 49.47 |
| Open 71 events, 43 rows, 14,255-byte reply | 12 | 34.27 / 39.68 / 39.68 | 66.11 / 66.13 / 66.13 |
| Fast scroll, four rows per display tick plus end | 143 | 4.42 / 5.79 / 17.42 | 66.12 / 66.13 / 66.14 |
| Expand 36,142-byte result, before | 12 | 32.44 / 37.73 / 37.73 | 66.10 / 82.79 / 82.79 |
| Expand 36,142-byte result, virtualized | 12 | 4.34 / 5.49 / 5.49 | 41.12 / 66.13 / 66.13 |
| Expand 1,048,576-byte result, before | 12 | 18.76 / 23.64 / 23.64 | 49.45 / 66.12 / 66.12 |
| Expand 1,048,576-byte result, virtualized | 12 | 5.16 / 10.73 / 10.73 | 32.78 / 32.80 / 32.80 |

**What the clock measures.** GPUI's `Window::on_next_frame` runs before drawing. `Window::present` and its optional profiler time `platform_window.draw`, which submits a Metal command buffer, not the screen update (`gpui-0.3.0/src/window.rs`, `gpui_platform_apple-0.3.0/src/metal_renderer.rs`). Neither a callback count nor time spent submitting is a presentation measurement. In the opt-in `measure` build only, `measure.m` intercepts `CAMetalLayer.nextDrawable` inside this single-window process and attaches `MTLDrawable.addPresentedHandler`. The end time is the drawable's **`presentedTime`**, not callback arrival. The SDK defines zero as skipped/not presented. There were zero such timestamps in the four post-virtualization logs. These measurements predate the final Stop asset and tool label fixes. `CACurrentMediaTime` supplies the start and acquisition times. Acquisition is an intermediate time, not CPU utilization or GPU execution time.

**What counts.** `src/measure.rs` adds non-drawing paint markers to rows intersecting the transcript clip. They record row numbers and the committed `TextViewState::rendered_text()` source and plain-text lengths, not the incoming label. A visible first output line records the byte count of the result backing its list. `measure.py` requires nonzero presentation times, all expected opens/expansions, actual scroll positions and coverage, and every distinct streamed revision in order. Repaints of old text, e.g. for a spinner, cannot substitute for progress. No screenshot or private text is needed. The probe adds some overhead. It doesn't verify individual glyphs or measure hardware input-to-photon latency.

- **Open** starts immediately before deserializing the in-memory JSON bytes, includes reduction and installation in a new `Transcript`, and ends with the full parsed tail on screen. The app clears the selection between samples. A first frame without the async parse does not count. Excludes file I/O, RPC, process startup and window creation. The first opens took 49.47 and 66.13 ms respectively. The shorter history had the larger visible Markdown body and needed another frame to finish parsing and laying it out.
- **Scroll** uses `MessageScrollerState::scroll_to_item` then `scroll_to_end`, not a simulated trackpad. All 143 positions reached the screen. The **142 presentation intervals** were **16.67 / 16.67 / 16.67 ms**, no missing positions. The roughly four-refresh delivery latency in the table is distinct from the time between displayed frames.
- **Expand** starts at the same toggle used by the disclosure button with the row brought to the top. The old single text element laid out the entire result, even when only the first part fit. The 36 KB sample had 887 varied lines; the synthetic MiB repeated a short log line, so byte count alone is not a cost model. A readonly `Editor` still prepared the large text on open. The final `ListState` indexes line starts on expansion, estimates heights and materializes only nearby lines in a capped panel with a vertical scrollbar. Short outputs stay inline. First expansions took 82.79 → 66.13 ms and 49.46 → 32.78 ms respectively. The before probe marked the expanded row; the final probe also requires the first output line itself. This measures opening the viewport, not reading every line. A single unbroken megabyte-long line remains untested.
- **Stream** starts with an empty conversation and delivers 100 bytes every 20 ms on a fixed monotonic schedule, applying all due fragments at each display callback. This avoids drifting with render speed and measures the UI, not network scheduling. Actual delivery intervals: **16.67 / 33.34 / 33.36 ms**. The ten sections each have a heading, nested list, table and 72-line Rust fence. `tree-sitter-rust` enables real syntax highlighting. The 395 revisions took **7.95 s** from first delivery through presentation of the last 39,488 source bytes (38,875 plain-text bytes). Delivery to parsed display was **66.13 / 66.14 / 66.14 ms**. All **474 presentation intervals** from first through final content were **16.67 / 16.67 / 33.33 ms**; the **394 intervals between new parsed revisions** were **16.67 / 33.33 / 66.67 ms**. The one gap over 34 ms was from 100 to 200 bytes, when the first Rust fence entered the document. The precise share of first-use highlighting, parsing and presentation queueing was not isolated. No sustained slowdown as the reply grew. GPUI Base's `TextViewState::set_text` recognizes an appended suffix and reparses the changing tail for ordinary Markdown, not the whole document unconditionally.

To repeat on a Mac, leave the window visible. Build once, then run sequentially from `spike/gpui/` with the local fixtures present:

```sh
cargo build --release --features measure --locked
for input in fixtures/*.json stream tool; do
  log=target/$(basename "$input").log
  target/release/ox-spike --measure "$input" > "$log" && python3 measure.py "$log" || break
done
```

The reporter checks the exact input shapes above. Synthetic wall-clock delivery is intentionally separate from socket and model testing. Not tested: other hardware, other refresh rates, screen readers, concurrent high-volume sessions or memory growth over a day.

## Streaming Markdown

Each assistant row holds a `TextViewState`, and every delta calls `set_text` with the whole reply (`src/transcript.rs`). In GPUI Base 1.0.0 that call does not reparse the whole reply:

- `set_text` recognizes text that extends the current text (`strip_prefix`) and hands only the delta to `push_str` (`gpui-base-1.0.0/src/text/state.rs`).
- Appends go to a background parser in compatible mode, which parses the old document's last block plus the delta again and keeps every earlier block (`range_highlight.rs`, `LeafRemap::new`).
- Parsing runs off the UI thread. When a stream outruns the parser, the newest finished result is committed as a prefix of the current text, so the view keeps advancing (`state.rs`, `commit_parsed_update`).

Three paths cost more. A document that defines a footnote is parsed whole on every append, because footnotes are numbered across the source (`document.rs`, `parses_whole`). Text that does not extend the current text is a full parse, synchronous when small and in the background otherwise. Each streaming reparse also deep-clones the document (`node.rs`), a per-append cost that grows with the reply; the 39 KB stream above includes it, but it was not measured separately.

## Open questions

- Approvals, reconnecting after a dropped connection, live workspace and session membership, and creating sessions.
- A single unbroken megabyte-long line in tool output, and a long reply with footnotes.
- The macOS IME candidate window, the system clipboard, trackpad scrolling, and a day of real use.
- An app bundle: signing, size, and launch time.

## Visual review

`capture.py` drives synthetic data only. The 16 final captures are in `screenshots/{empty,session,stream,sidebar}-{1100x780,640x780}-{dark,light}.png`. Start with `session-640x780-dark.png` and `stream-640x780-light.png`. The long sidebar has 56 sessions in four groups. The streaming scene captures a growing reply, not a static loading indicator.

The supervising reviewer inspected representative dark and light screenshots at both widths. The native shell was restrained and the code block and table rendered well. Issues found and addressed against the design checklist:

- **Task and hierarchy:** the selected session lacked a title. A toolbar now names the session. The empty state tells the user to select one.
- **Space and actions:** the narrow composer had a spinner plus both Stop and Send. One button now switches between Send and Stop; Enter does not send while running. Progress is next to the transcript, not squeezed into the input. The initial outline square looked like a checkbox, so Stop uses Lucide `CircleStop` with an accessible name and tooltip. **The driver found and clicked Stop even when the glyph was blank.** The reviewer caught this in a screenshot. The full `assets::IconName` catalog includes `CircleStop`, but the default `assets::Assets` only embeds the component subset. The app now registers `assets::AllAssets`. A regression test loads the button's actual path through the same source and parses the SVG with GPUI. It failed with `could not find asset at path "icons/circle-stop.svg"` on the default bundle.
- **Navigation:** repeated idle text consumed label space. Idle has no suffix; running has a spinner, action required has a warning icon and parked has muted text. Accessible labels retain the state. A `ResizablePanelGroup` and `SidebarToggleButton` replace the fixed-width sidebar. At 640 the default was 192 logical pixels; dragging to 230 moved the input's leading edge by 38. Collapse and restore hid and returned the three demo rows without clearing the session.
- **Disclosure:** tool names alone were ambiguous. Each now has a muted, truncated argument summary. Open details use the theme's monospace face and muted surface, with muted Input and Output labels. A hairline between the two was not visible in the dark capture. Tool output and consecutive reasoning fragments start collapsed. The full result stays available without making the transcript row hundreds of thousands of pixels high.
- **Selection and alignment:** apparent extra selections were driver hover. Moving the pointer to empty toolbar space removed them. The driver checked row and composer leading edges, last-row clearance, selected items, disclosure states and the running control. The session and stream scenes were recaptured after the icon bundle and section label changes. The automated checks establish asset loading and layout, not the final appearance. The stock dark Markdown table header still looked low-contrast. No measured contrast, zoom, full keyboard-navigation, reduced-motion, localization or assistive-technology sign-off.

```sh
cargo build --features driver --locked
python3 capture.py
```

## Live transport and editing

`src/rpc.rs` uses blocking reader and writer threads and one ordered `async_channel`. `Client` retains the `cx.spawn_in` reader; `WeakEntity::update_in` applies events on the window thread. Switching supersedes an earlier load. Only the matching `session/get` installs a transcript that accepts deltas. No extra async runtime, custom layout or daemon change. The queues are unbounded; this is not a backpressure or reconnect test.

A native driver run at 640×780 used only the dev scratch workspace `/tmp/ox-gpui-nbxv8ha8`, session `X8Rfd8rdJb9`, `claude` / `claude-haiku-5-5` / `low` / `yolo`. One Enter submission replaced Send with Stop. The driver saw eight distinct reply lengths (19 to 145 characters) before clicking Stop. Idle and Send returned. An independent `session/get` confirmed `is_error`, `interrupted` and `stopped_by: user`. An earlier complete turn reached idle with 44 observed lengths and no duplicate final reply. These are driver observations, not frame times.

`TextareaState::submit_on_enter(true)` and `InputEvent::PressEnter` support multiline editing. Earlier native checks exercised Shift-Enter, Command-Z and retention of a rejected draft. The headless `TestInput` check marked `に`, committed `日本語`, undid it, pasted two lines via the test clipboard and inserted a third before checking the RPC. The real IME candidate window and macOS clipboard still need a person.

```sh
OX_DEV_SOCKET=../../.state/oxd.sock GPUI_KIT_DRIVER=stdin GPUI_KIT_DRIVER_SIZE=640x780 cargo run --locked --features driver
```

Use one command per line: `find role:treeitem`, `click role:treeitem` (when unique), `find role:listitem`, `find label:Message`, `type ...`, `key shift-enter`, `key enter`, `find label:Stop`, `click label:Stop`, `quit`. Wait for each relevant state before acting.

## Build and API notes

`cargo build --release`, `cargo clippy --all-targets --all-features -- -D warnings`, `cargo fmt --check` and `cargo test` passed. Four tests passed: one asset regression test and three GPUI UI tests. The UI tests cover snapshot/update ordering and input, collapsed reasoning and a 20,000-line tool result, and tail following over 5,000 synthetic entries. The last test's 120 debug headless mutation-plus-render samples were 2.74 / 3.04 / 3.46 ms; these exclude GPU presentation. Default release executable **32,618,784 bytes (31.1 MiB) with the full icon bundle, up from 31,669,776 bytes (30.2 MiB) with the component subset**, not an app bundle. The earlier pre-highlighting dev build took 42.42 s fresh with dependencies downloaded and 1.50 s incremental, Cargo 1.100.0.

The [Sidebar documentation](https://gpui-kit.com/component/sidebar.md) shows `Sidebar::new()`; Component 1.0.0 requires an ID. `Collapsible` is controlled, not self-toggling. The driver sees registered accessibility properties, not arbitrary rendered text, so the transcript rows have accessible labels and `.test_support()`. `MessageScroller` virtualizes variable-height messages, `Message`/`Bubble` lay them out, and `TextView` renders Markdown. The app owns tool pairing, disclosure state, history reduction and RPC policy. Sidebar groups are virtualized, but this spike still constructs menu items for all sessions.
