# 7. Performance

Measuring and tuning the finished client.

**Scenes:** none.

## Rules

- Measure switching sessions, streaming a long reply, scrolling a long
  transcript, a large sidebar, and a large file tree on the Mac in Chromium and
  Safari, as decided below.
- Set budgets from those measurements, then tune until each is met.
- The `web-modules` tag holds an earlier benchmark harness in
  `cmd/ox/web/bench`, which this milestone may revive or replace.

## Decisions made during the build

- Measurements run on the Mac, with no physical iPhone. Chromium matters most
  and Safari second; Safari's numbers stand for both macOS and iOS.

## Production baseline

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
