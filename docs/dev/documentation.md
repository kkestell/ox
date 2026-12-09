---
owns: >-
  Scenes, the stand-in `oxd`, capturing the web client's screenshots, checking
  the phone layout in the iOS Simulator, and the web client's performance
  checks.
leaves:
  web-client.md: The web client's structure and conventions.
  ../../README.md: The list of development commands.
---

# Scenes and screenshots

Scenes in `docs/screenshots/*.json` declare synthetic workspaces, sessions,
transcripts, approvals, session directories, images, drafts, and skills, and
inherit shared defaults from `docs/screenshots/_base.json` through `base`.
Scenes named `parity-*` cover the states of the interface that the documentation
scenes leave out.

[`scripts/screenshots.py`](../../scripts/screenshots.py) serves a scene as a
stand-in `oxd` on a Unix socket in a temporary folder. It answers `oxd`'s
JSON-RPC methods (`workspace/list`, `workspace/get`, `harness/list`,
`skill/list`, `remote/pairing`, `openrouter/get`, `openrouter/set`,
`openrouter/clear`, `session/create`, `session/get`, `session/image`,
`session/list_folder`, `session/list_changes`, `session/read_file`,
`session/mark_read`, `session/configure`, `session/send`, `session/interrupt`,
`session/pin`, `session/unpin`, `session/rename`, `session/archive`,
`session/unarchive`, `session/destroy`, `workspace/create`, `workspace/remove`).
It also answers `stand-in/notify`, `{ method, params }`, which tests use to send
every connection a notification as `oxd` would; the `unread` a `session/unread`
sets, or a `session/read` clears, holds for later calls and listings. Sends
normally fail with "the stand-in oxd runs no harness". Sessions with
`accept_prompts: true` instead accept one queued prompt, publish its assigned
message ID and working state, and preserve a pending approval's state. Interrupt
cancels a queued prompt and ends the simulated turn. The live state and queue
are used by later snapshots and listings, including state and queue changes from
scripted `stand-in/notify` updates. Creation returns the new IDs before
publishing the listed session and its first queued input. Create and send accept
text, image bytes, or both; `session/image` serves each accepted image by its
assigned ID and detected type. A scene's `images` are drawn by ImageMagick. A
session's `directories` entry maps paths to text in `file_contents`, refusal
reasons in `file_errors`, and ImageMagick specifications in `file_images`. A
file image specification with `corrupt: true` returns only its PNG signature for
exercising browser decode failure. To open a scene in a browser, serve it and
run the relay command it prints:

```sh
scripts/screenshots.py serve parity-messages
```

The web client's Playwright tests in `cmd/ox/web/tests` serve the same way, as
`make screenshots` does: each test writes a scene of its own onto `_base.json`,
serves it through the stand-in `oxd`, and opens the client through `ox`.

## Checking performance budgets

On the Mac, run `make profile-web` with Safari's Settings → Developer → Allow
remote automation enabled. Keep the Mac awake and the Safari automation window
visible and undisturbed. The target drives the normal production client through
`ox` against the scene stand-in, first in Playwright's pinned headless Chromium,
then in installed, headed Safari through `safaridriver`. Both use a desktop
viewport without CPU throttling. This is not an iPhone run.

Each browser gets three independent scenes and pages for each of five actions:
open a 1,000-turn session from a short chat; follow 240 fragments at 40/s;
scroll the long history upward over 120 frames; show 1,000 sessions in
Workspaces from empty Active; and expand a folder with 1,000 files. Keep the
machine otherwise quiet. The metrics are lab measures, not field input latency
or GPU paint time.

- Chromium reads the CDP `Performance` counters in the `threadTicks` time domain
  before and after each action, including two animation frames after the content
  commits or the scroll ends. `TaskDuration` measures main-thread CPU time
  including short tasks, rather than time waiting for a frame or relay response.
  Activation uses the total; streaming divides by 240 delivered fragments and
  scrolling by 120 steps. The sample retains script, layout and style CPU times,
  plus activation wall time or frame intervals for diagnosis. Missing or zero
  main-thread CPU time fails the sample.
- Safari measures DOM activation to two frames after commit, and nearest-rank
  frame-interval p95 during streaming and scrolling. Before and after each
  action, an empty Safari page must sustain a frame p95 of at most 20 ms over
  120 intervals; otherwise the sample is invalid.

Each sample must reach its content, not just a loading or selection flag. The
stream needs the acknowledged source cadence, checkpoints on distinct frames,
the exact rendered reply and bottom following; the scroll must reveal an older,
previously unmounted passage. List checks reach a distant row after the timed
action. A hidden page or page error invalidates the sample. The median of three
valid samples is compared at full precision to the fixed
[production baseline's limits](#production-baseline). A slow sample is not
retried. The run replaces `.state/web-profile/` with per-repetition
`result.json` files (environment, raw timing and outcome) or failure
diagnostics, plus `matrix.json` (all samples, ranges, medians, limits and
verdicts). An over-budget median, missing or invalid measurement, absent limit
or browser/driver failure makes the command exit nonzero. WebKit is not a
substitute for Safari.

### Production baseline

`make profile-web` measures the finished production build on the scene stand-in,
without CPU slowdown. Each scenario gets three independent pages and scenes per
browser. Activation starts immediately before clicking the DOM control,
excluding hardware input and driver round trips. Both browsers require the same
content. The budgets are lab proxies, not GPU paint times or field INP.

| Scenario | Work and measurement                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session  | Short chat → newest visible passage of a 1,000-turn session (3,000 finished rows, 5,000 updates); activation to content.                          |
| Stream   | Bottom of the same history; 240 acknowledged Markdown fragments at 40/s through the final marker.                                                 |
| Scroll   | From the bottom of that transcript, 120 upward steps of 120 CSS pixels on consecutive animation frames, revealing a previously unmounted passage. |
| Sidebar  | Empty Active → Workspaces with 1,000 parked sessions across ten workspaces; activation to visible session.                                        |
| Files    | Expand one closed folder with 1,000 children and 50 Git changes; activation to visible child.                                                     |

Chromium measures renderer main-thread CPU time with the CDP `Performance`
`TaskDuration` counter in the `threadTicks` domain. Session, sidebar and file
activation use the total CPU time from before the action through two frames
after commit. Stream and scroll divide total CPU time by the fixed number of
fragments and scroll steps respectively. The counter includes short tasks and
rendering work, unlike thresholded long-animation-frame observations. It does
not count idle waits for the relay, the next frame or CPU scheduling. A zero
counter delta invalidates the sample. Activation elapsed time, frame intervals
and the script, style and layout CPU counters remain diagnostic evidence. An
empty Chromium page here measured 66.7 ms frame p95 headless and 33.3 ms headed;
frame intervals do not isolate client work on this machine. CPU time per
fragment or step detects aggregate work regressions, not isolated dropped
frames. Safari measures the interaction latency and frame cadence themselves.

Safari measures activation through two animation frames after content commits,
and the nearest-rank p95 of consecutive frame intervals during scroll and stream
(through two frames after the final marker). An empty page before and after each
Safari action must sustain a frame p95 of at most 20 ms across 120 intervals; a
failed control invalidates the sample. The empty-page reference measured 18 ms.

The frozen limit is 120% of the first valid measured median, rounded up to 5 ms
for activation, 0.1 ms for Chromium CPU time per fragment or step, or 1 ms for
Safari frame p95, then capped. The 20% is lab regression headroom, not a
standard. The local sidebar ceiling is 100 ms
([RAIL response](https://web.dev/articles/rail)); the session and folder
ceilings are 200 ms, informed by the
[good INP threshold](https://web.dev/articles/inp) and its use at
[QuintoAndar](https://web.dev/case-studies/quintoandar-inp). Chromium activation
ceilings constrain just the CPU portion of these response targets. The CPU
ceiling for stream and scroll is 10 ms per fragment or step, informed by the
app's rendering work allowance within a
[16.7 ms frame interval at 60 Hz](https://web.dev/articles/rendering-performance).
Safari's frame p95 ceiling is 20 ms, allowing scheduling tolerance. The gate
compares full precision, including when the baseline itself misses.

2026-12-09, Apple M4 Max (arm64), macOS 27.2.1. Chromium calibration at
`99c7d1b`, Safari at `ffdbef2`, both with uncommitted benchmark changes. Actual
inner viewport: 1200×660 CSS pixels in both engines. Chromium 159.0.8154.6 ran
headless at DPR 1; installed Safari 27.2 ran headed at DPR 2. Safari is a
desktop proxy, not a measurement of a physical iPhone. All values below are
milliseconds, displayed to two decimals for Chromium CPU time per fragment and
scroll step and one decimal otherwise. Chromium's baseline uses CPU time; Safari
retains its original activation and frame p95 calibration.

| Browser  | Scenario | Three samples    | Median | Frozen limit | Baseline verdict |
| -------- | -------- | ---------------- | -----: | -----------: | ---------------- |
| Chromium | Session  | 28.2, 22.7, 25.5 |   25.5 |           35 | Pass             |
| Chromium | Stream   | 2.29, 2.43, 2.41 |   2.41 |          2.9 | Pass             |
| Chromium | Scroll   | 1.81, 1.97, 1.84 |   1.84 |          2.3 | Pass             |
| Chromium | Sidebar  | 32.9, 39.3, 33.6 |   33.6 |           45 | Pass             |
| Chromium | Files    | 62.9, 54.6, 53.7 |   54.6 |           70 | Pass             |
| Safari   | Session  | 64, 64, 66       |     64 |           80 | Pass             |
| Safari   | Stream   | 18, 18, 18       |     18 |           20 | Pass             |
| Safari   | Scroll   | 18, 17, 18       |     18 |           20 | Pass             |
| Safari   | Sidebar  | 60, 62, 65       |     62 |           75 | Pass             |
| Safari   | Files    | 96, 95, 97       |     96 |          120 | Pass             |

All ten baseline medians pass. One independent `make profile-web` run with the
frozen limits also passed all ten budgets (30 valid samples). In table order,
its Chromium medians were 27.5, 2.39, 2.00, 33.7 and 55.1 ms; Safari's were 80,
17, 18, 52 and 84 ms.

## Profiling long transcripts

`make profile-transcript` runs an opt-in Playwright benchmark, separate from the
ordinary test suite and `make profile-web`. Its WebKit project is Playwright's
engine, not installed Safari. It generates a scene on `_base.json` with 1,000
completed prompt/reply/tool turns (3,000 finished rows and 5,000 recorded
updates). The existing stand-in `oxd` and real relay deliver the snapshot and
then 240 text fragments at 40 updates/s after a live prompt. The reply contains
paragraphs, a list, and growing TypeScript fences. The page opens at the newest
passage in dark mode without admitting older rows. Each browser and build mode
gets a fresh scene and page; the four passes run serially without retries.

The normal production build supplies frame intervals and browser measurements. A
separate production React profiling build aliases `react-dom/client` to
`react-dom/profiling`; the page observes the renderer's scheduler `Commit`
intervals through `console.timeStamp` without changing the app. The reported
intervals measure the synchronous commit phase, not rendering time or the full
update cost. React emits only positive-duration intervals at the browser's clock
resolution, so their count is not necessarily the number of commits.
Profiling-build frame and browser measurements are not production figures.

The runner records monotonic notification-send timestamps; a page init script
observes the actual SSE arrival timestamps and checks checkpoint paragraphs as
the transcript DOM changes. The measurement starts after the snapshot, prompt,
and fonts settle and ends after the final marker appears and two animation
frames elapse. The production figures include `requestAnimationFrame` intervals
(not GPU paint costs), `PerformanceObserver` long-task count and longest
duration, and Chromium CDP `TaskDuration`, `ScriptDuration`, `LayoutDuration`,
and `RecalcStyleDuration` deltas in milliseconds, per fragment and as a
percentage of elapsed time. Task duration is browser work, not React cost. Where
an API is absent, the report names the reason rather than reporting zero. CDP
and the long-task observer are unavailable in the measured WebKit version.

A sample is valid only if the snapshot contains the expected history, older rows
are not mounted, all 240 acknowledged fragments arrive in order with exact
identity and content, the source rate is within 10% of its target, and at least
four intermediate checkpoints appear before the final fragment arrives. The
runner checks the content and bottom following before and after turn
finalization; page errors, reconnects, or visibility changes invalidate the
sample. A profiling pass with a supported timestamp API must observe commits at
mount and while streaming. There is no timing budget: a slow valid sample is
evidence, not a failed assertion.

The run replaces `.state/transcript-profile/`. Its project-separated folders
contain `result.json` (environment, fixture, raw timestamps, samples, and
summary) and `transcript.png` on success, or `diagnostic.json` and a trace on
failure. Detailed content checks, artifact capture, and finalization are outside
the streaming measurement. Generated scenes and profiling builds are temporary.
Results are machine-specific.

## Capturing the web client

[`scripts/capture.py`](../../scripts/capture.py) captures the web client in each
scene, light and dark, writing
`.state/screenshots/<scene>/<platform>-<scheme>.png` and printing their paths:

```sh
make screenshots                                     # every scene, desktop and phone
make screenshots ONLY="parity-tools" PLATFORM=phone  # selected scenes and platform
```

It builds the web client and `ox`, serves each scene through `ox -socket` on the
stand-in `oxd`, and captures it with Playwright from `cmd/ox/web`, through
[`scripts/webshot.mjs`](../../scripts/webshot.mjs). A scene's `platforms` lists
the platforms it is captured on, `desktop` by default:

| Platform  | Browser  | Viewport                                  | Scale |
| --------- | -------- | ----------------------------------------- | ----- |
| `desktop` | Chromium | The scene's `window`, 1440×900 by default | 2     |
| `phone`   | WebKit   | 402×778                                   | 3     |

Light and dark come from `prefers-color-scheme`. The page opens at `#<select>`.
A scene's `drafts` are written to the page's `localStorage` before it loads.
`desktop_actions` and `phone_actions` then bring the page to the state to
capture. Indices are zero-based and default to zero:

| Step                            | Does                                                    |
| ------------------------------- | ------------------------------------------------------- |
| `["click", role, name, index?]` | Clicks by exact ARIA role and name.                     |
| `["click-text", text]`          | Clicks the first exact text match.                      |
| `["context-menu", role, name]`  | Dispatches a context-menu event.                        |
| `["type", role, name, text]`    | Clicks and types, using Shift+Enter for line breaks.    |
| `["type-label", name, text]`    | Clicks and types into a field found by its exact label. |
| `["scroll", points]`            | Scrolls at the window's middle; positive scrolls up.    |
| `["attach", image, ...]`        | Attaches the scene's images to the file input.          |
| `["wait", role, name]`          | Waits for an element.                                   |
| `["wait-text", text]`           | Waits for an exact text match.                          |

Each step waits until the stand-in `oxd` has answered the requests it set off.
`desktop_capture` and `phone_capture` capture an element by `[role, name,
index?]` rather than the full viewport. A failed action or uncaught page error
makes the capture exit nonzero; a page that makes no request to `oxd` stops it
at the first scene.

## Checking the phone layout in the iOS Simulator

Safari in a booted iOS Simulator is driven from the command line, with no
Simulator window. [AXe](https://github.com/cameroncooke/AXe) sends its taps:

```sh
brew install cameroncooke/axe/axe
```

Serve a scene and run the relay command it prints, then open the client at the
level to check, by its URL hash:

```sh
UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl ui "$UDID" appearance dark
xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#<session>"
xcrun simctl io "$UDID" screenshot session-dark.png
axe tap -x <x> -y <y> --udid "$UDID" --tap-style physical
```

`axe tap` takes a point in screen coordinates: a pixel position in the
screenshot divided by the device's scale, 3 on current iPhones. Safari receives
the tap as trusted touch, pointer, and click events.
