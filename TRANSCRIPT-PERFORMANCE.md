# Transcript performance handoff

This is the consolidated investigation record from two performance sessions. The branch `transcript-performance` keeps the SwiftUI transcript, including Markdown, selection and scrolling. The native rendering experiments are measurement probes, not proposed replacement UI. The current implementation is a checkpoint, not the end of the optimization work.

## Target and current result

A normal streaming turn originally kept the Mac main thread about 38–40% busy at 17 incoming updates/s, with roughly 22–24 ms of main-thread CPU per update. Aim for under 8 ms, preferably under 4 ms for ordinary text. A 60 Hz frame is 16.7 ms; a 120 Hz frame is 8.3 ms. CPU averages per incoming update are not frame-duration measurements or worst-case latency, particularly when updates are coalesced.

### Latest combined result

The phase1 follow-up keeps the SwiftUI approach and adds three changes: table row/cell value iteration, a stable selectable code `Text` with off-main attributed-string construction, and an adaptive-window filling correction. The original checkpoint is `ca5506a`. Clean, sequential paired release-build runs against that checkpoint (same stream, machine, fixture, and window size):

| Scenario | Rate/s | Background checkpoint → combined ms/update | Background busy | Foreground checkpoint → combined ms/update | Foreground busy |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prose | 17 | 11.98 → 12.47 | 20.3% → 21.1% | 12.54 → 12.71 | 21.3% → 21.6% |
| Tools | 20 | 17.39 → 17.42 | 34.7% → 34.8% | — | — |
| Table | 40 | 16.07 → 10.74 | 62.1% → 40.8% | 17.54 → 11.94 | 64.7% → 45.5% |
| Code | 40 | 17.00 → 14.82 | 67.5% → 59.0% | 17.65 → 15.28 | 70.3% → 60.6% |

One pair per workload here; repeated isolated experiments below establish the table and code gains. All background screenshot pairs are byte-identical, as is the foreground code pair. Foreground prose/table screenshots differ and were not manually compared. The combined changes preserve the prior prose/tools performance within measurement variation; **the target budget remains unmet, particularly for prose, tools and code**. Table also remains above 8 ms. These are CPU averages per incoming event, not frame durations or per-render costs. No new throttling. Not a fresh A/B against main.

Phase1 bundles/logs under `/tmp/oxperf/phase1`: `candidate.app` (checkpoint), `combined.app` (all changes), `combo-*.log/png`, `fg-*.log/png`. Detailed reports: `REPORT.md`, `TABLE-EXPERIMENT.md`, `CODE-EXPERIMENT.md`, `COMBINED.md` in that directory. Combined automated validation passed; manual interaction and PR-ready screenshots are recorded below.

### Earlier checkpoint result against main

The original alternating-build A/B against `42deb45` (same machine, release builds, same recorded streams, selected session in a background window, no additional throttling):

| Scenario | Rate/s | Main ms/update | Branch ms/update | Reduction | Main → branch busy time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prose | 17 | 21.93 | 12.59 | 43% | 37.2% → 21.3% |
| Tools | 20 | 19.14 | 15.24 | 20% | 38.1% → 30.4% |
| Table | 40 | 22.20 | 17.02 | 23% | 82.3% → 62.4% |
| Code | 40 | 22.76 | 17.16 | 25% | 90.0% → 68.3% |

Logs: `/tmp/oxperf/swiftui/last-suite.log`; individual runs in the same directory. Baseline and candidate app bundles are `base.app` and `selected.app`. Final prose RSS was 250 MB on main and 160 MB on the branch. Earlier repetitions on `bfd318f` yielded 23.34–23.36 ms before and 11.53–12.71 ms after. A run after updating to `42deb45` measured 10.70 ms; use the latest paired results above rather than the best individual run. Catch-up is generally small, but the harness's 1.5-second idle polling resolution makes single catch-up measurements imprecise. Code and tables still exceed the desired budget.

## Original diagnosis

Instruments trace of prose at 17/s, Mac window in background, build `4dedefb` plus coalescing before #480: `/tmp/oxperf/trace/swiftui17.trace`. Parsed data: `/tmp/oxperf/trace/{groups2.pkl,updates.pkl,tp.pkl}`.

| Share | ms/update | Cost |
| --- | ---: | --- |
| 51% | 11.2 | SwiftUI view-graph update of the window |
| 14% | 3.0 | Session menu body (`OxCommands`), including 2.1 ms in `Store.sessionGroups`, mostly removed by #480 |
| 32% | 7.1 | Core Animation commit: window layout 4.5, layer commit 1.4, display 1.2 |

Ox's own work was small: `Store.apply` 0.6 ms, changed `RowView.body` 0.2 ms, Markdown parsing 0.1 ms, text layout and drawing about 1 ms. AttributeGraph bookkeeping included `propagate_dirty` 2.0 ms and `UpdateStack::update` 1.7 ms. Approximately 1,750 graph nodes became dirty per text delta because all 200 transcript rows hung off a single observed `Store.transcript`. The composer also reran (~1 ms); the original trace saw writes to `chats` and two transcript writes (`.none` then `.live`) per update. The original agent's proposed fix was row-local observation, independent composer and menu dependencies, and eliminating the temporary store writes. Its predicted 8–10 ms result was an estimate, not a measurement.

### Changes already merged before this branch

- #480: compute sidebar order once per menu check (menu 1.99 ms to 0.71 ms).
- #481: list files only while the inspector is shown (no git processes in oxd from hidden inspector refreshes).
- #488: coalesce updates in `Connection.Inbox`; the store applies a batch then sleeps 50 ms. Fixed falling behind: prose 130/s from 3.1 s to 0.05 s behind; 200-row table from 84 s to 1.6 s.

The #488 description overstated its busy-time reduction by 4–12 percentage points. Merged-head measurements from `/tmp/oxperf/coalesce/suite-final.log`: prose 17/s 38.6%, 40/s 44.2%, 130/s 58.4%; table 83.0%; list 72.1%; code 90.7% (catch-up 0.03 s); tools 49.9%. Compare against the same-session baseline in `/tmp/oxperf/ab/ab.log`, not the PR description.

## Implementation on this branch

- `apple/Sources/OxKit/LiveTranscript.swift`: a main-actor observable projection of the existing value-type `Transcript` reducer. Rows retain their identities, with each row independently observable. Queue, approval, settings, pending settings and usage metadata are separate observed properties, only assigned when changed. Snapshot reduction still happens off the main thread in the connection's decode path.
- `Transcript.apply` returns the first potentially changed row index. Ordinary deltas reconcile the tail, while tool results and turn endings can update older rows. `Store.apply` flushes consecutive selected-session updates into the projection before the next event or reply; it no longer temporarily clears and replaces the transcript in the store. The menu and composer no longer depend on streaming row contents.
- `apple/Sources/Ox/TranscriptView.swift`: `ObservedRowView` reads its row and predecessor, rather than having the entire row list observe their contents. The actual rendering remains SwiftUI `RowView` and `MarkdownView`. The Mac session detail is in an `NSHostingView` with `sizingOptions = []`, giving it a separate SwiftUI graph sized by the split view, not a new native text renderer. Extending the hosting view to the top safe-area edge restored the toolbar appearance in benchmark screenshots.
- `apple/Sources/OxKit/Window.swift`: Mac following window begins with 12 rows, expanding to fit 1.5 viewports when more rows are available. iPhone starts at 200. While filling, keep the first row even as new rows arrive; otherwise evicting a short row can keep content height unchanged and prevent another fit callback. Once fitted, retain the measured row count as the following capacity; rebase an incomplete fill when following resumes. Earlier history still loads in 200-row steps; exact eager layout avoids estimated-height scroll bugs of lazy layout. A size-change bottom anchor and `Follow` keep scrolling behavior. Avoid writing unchanged follow/window state in geometry callbacks.
- `apple/Sources/Ox/MarkdownView.swift`: table loops iterate enumerated row and cell values rather than indices into captured whole-table arrays. Keep the existing positional IDs, Grid layout, header/divider and selection.
- `apple/Sources/Ox/CodeText.swift`: a single `Text` identity switches between plain and colored content; parsing and construction of the attributed result run off the main actor. As before, each changed code string starts a cancellable highlight task; until the matching result arrives the text is plain. No additional highlight delay.
- `StoreTests.growingReplyInvalidatesOnlyItsRow` proves a delta notifies the tail but not the preceding row, list, composer/menu dependencies, and that a newly closed chunk preserves row identity. `WindowTests.aSmallWindowExpandsUntilItHasRoomToScroll` covers adaptive sizing and earlier-history expansion.

The code was brought forward from `bfd318f` to `42deb45`, including the new pending model/effort configuration field and the removal of the compact composer on main.

## Experiments and what they taught us

The first A/B (40.23 → 26.38 ms) ran while a simulator was booting. Discard those absolute numbers: CPU contention changes the measured cost considerably. Cleaner prose 17/s comparisons and experiments:

| Experiment | Main-thread ms/update | Decision |
| --- | ---: | --- |
| Original main | 23.8–24.3 | Baseline at `bfd318f` |
| Per-row observation | 21.88 | Keep: isolates streaming changes, but only a modest CPU gain alone |
| Group 20 rows in nested stacks | 21.70 | No meaningful gain; discarded |
| Fixed 40-row window | 16.07 | Helpful, but history must remain reachable on tall windows and short rows |
| Separate SwiftUI session hosting graph, 200 rows | 17.55 | Helpful; keep after safe-area correction |
| Hosting graph + fixed 24 rows | 11.46 | Helpful; replace fixed count with adaptive window |
| Separate hosting for only the streaming row | 22.49 | No gain; discarded |
| GeometryReader around detail | 21.44 | No meaningful gain; discarded |
| Adaptive 24-row window without hosting isolation | 13.30 | Helpful |
| Separate hosting + adaptive 12-row minimum | 11.44 | Candidate design |
| LazyVStack instead of VStack | 12.42 | Slower than eager adaptive layout (~10.7–11.0); discarded |
| Fixed viewport width with GeometryReader | 12.31 | No gain; discarded |
| One-block Markdown fast path and Equatable blocks + no-op follow guard | 10.99 vs 10.70 | No measurable gain; revert Markdown changes, keep the guard |
| Disable text selection | 8.87 | Meaningful cost, but selection is a required feature; restored |
| Reduce adaptive minimum from 12 to 4 | 12.54 | No gain; restore 12 |

Most comparisons were single runs and not all at the same revision; interpret small differences as noise. Logs and snapshots of historical builds: `/tmp/oxperf/rows/`, `/tmp/oxperf/final/`, `/tmp/oxperf/swiftui/`. On the subsequent separate-host/adaptive-window sample, inclusive samples showed about 52% SwiftUI `GraphHost.flushTransactions` and 43% Core Animation commit, including 27% window layout. These sampling shares overlap and are not exact exclusive CPU accounting. The principal remaining cost is rendering/layout and framework graph processing, not parsing the incoming messages. Sample: `/tmp/oxperf/run/host12-sample.sample`. The earlier 40-row sample is `/tmp/oxperf/run/forty-sample.sample`.

### Phase1: targeted CPU profiles and experiments

Reproduced clean checkpoint baseline at 12.45/15.96/17.01/17.40 ms per incoming event for prose/table/code/tools respectively. Twelve-second Animation Hitches traces, separate from the clean runs, contain Time Profiler data. The following are inclusive shares of **running main-thread samples**, not exclusive CPU components (they overlap):

| Stack | Prose | Table | Code | Tools |
| --- | ---: | ---: | ---: | ---: |
| `GraphHost.flushTransactions` | 52.5% | 87.9% | 50.3% | 52.2% |
| `AG::Graph::UpdateStack::update` | 49.2% | 87.6% | 50.2% | 53.0% |
| CA transaction commit | 39.1% | 11.8% | 40.1% | 42.1% |
| NSWindow layout | 24.9% | 5.6% | 5.1% | 32.2% |
| `parseMarkdown` | 4.0% | 8.8% | <2% | <2% |
| `ForEachChild.updateValue` | — | 63.7% | — | — |
| `TextSelectionConfigurationForText.updateValue` | <2% | <2% | 34.0% | <2% |

**Table:** the expensive `ForEachChild.updateValue` stack compared captured arrays of attributed strings, not primarily Grid layout. Pass row and cell values into the closures, preserve positional IDs. Two alternating pairs (ms/event): 16.31 → 10.77, 17.11 → 10.84; mean reduction 35.3%. Control prose17 12.64 → 12.64, list40 10.27 → 10.23. All paired screenshots byte-identical. Matching 12-second trace running samples in `ForEachChild.updateValue` fell from 4,714 (63.7%) to 330 (6.9%), and `AttributedString.==` from 4,820 to 594. This confirms the mechanism, not just an improved CPU average.

**Code:** a plain-code probe preserving selection but dropping syntax highlighting gave 8.24/8.20 ms/event vs 17.02/17.01, a 51.7% reduction; discarded as not feature-equivalent. Off-main attributed construction alone measured 15.78/15.69 vs 17.00/17.00; some CPU merely moved to another thread. Add a stable `Text` identity rather than swapping view branches. Final repeated pairs 17.01 → 14.89 and 17.02 → 15.01 (12.1% reduction). Whole-process CPU 14.59 s → 14.18 s. All four final screenshots byte-identical; code17 control (less coalesced) 37.85 → 32.63 ms/event, matching midstream plain and final colored screenshots. Midstream highlighting latency was not quantified. Profile selection-query and stack child-cache paths fell from ~2,500 samples each to almost none, but attributed text resolution remains expensive under other graph paths. Keep selection and highlighting; the remaining plain-code gap is not evidence that optimizing tree-sitter alone will close it.

**Prose/tools:** graph updates and commits remain the principal bottlenecks; tools `Store.apply` 3.0%, `LiveTranscript.apply` 2.5%, dirty propagation 8.9%. Investigate exact layout/dependencies and compare tool append versus prior-result updates, not speculative reducer or Markdown caching. Prose parsing is only 4% of sampled CPU. Focus on common framework layout and graph costs.

### Wall-time measurements

Animation Hitches' `hitches-updates` table measures app update durations per swap/surface, not one per incoming event. Join `hitches-frame-lifetimes` on attached-process swap ID to exclude unrelated frames; these lifetimes include compositor/presentation scheduling. Neither measure is end-to-end input-to-display latency. Three app surfaces in the background captures, more updates when work coalesces less; absolute hitch detector counts are not independent missed frames or comparable FPS. Single 12-second traces start near stream onset, not the complete workload or all late growth. These are useful tail-latency indicators, not robust latency benchmarks.

| Scenario/window | App update count | Median ms | p95 ms | Max ms | >16.7 ms events | Joined frame lifetime p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Prose17 background checkpoint | 295 | 3.11 | 14.48 | 21.73 | 5 | 63.59 |
| Tools20 background checkpoint | 317 | 10.66 | 14.19 | 36.77 | 5 | 64.52 |
| Table40 background checkpoint → table fix | 229 → 336 | 4.67 → 7.20 | 18.08 → 9.88 | 60.48 → 23.39 | 18 → 11 | 201.97 → 68.60 |
| Code40 background checkpoint → code fix | 521 → 486 | 7.85 → 5.70 | 16.38 → 15.57 | 50.20 → 47.94 | 21 → 12 | 70.34 → 62.78 |
| Prose17 foreground checkpoint → combined | 310 → 329 | 5.24 → 5.00 | 13.40 → 13.26 | 27.20 → 21.62 | 5 → 2 | 55.13 → 56.97 |
| Table40 foreground checkpoint → combined | 272 → 410 | 7.57 → 9.98 | 23.15 → 19.65 | 36.22 → 36.34 | 29 → 32 | 177.35 → 60.04 |
| Code40 foreground checkpoint | 579 | 8.79 | 24.13 | 60.17 | 83 | 69.57 |

Foreground combined code trace recorded but not exported due to disk pressure. Its traced CPU average 15.95 vs checkpoint 18.47 ms/event is not the clean A/B. Table renders more update events while reducing tail frame lifetime; don't infer worse smoothness from more detector events. Preserve interaction validation separately from screenshot/CPU measurement.

### Native rendering probes: establish the floor

The user asked to ignore visual fidelity temporarily, then chose to retain SwiftUI. The probes kept the sidebar, composer, connection, reducer and batching unchanged while substituting different transcript surfaces. Results in ms of main-thread CPU per incoming update:

| Surface | Prose 17/s | Tools 20/s | Table 40/s | Code 40/s | Prose 130/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Optimized SwiftUI (earlier revision) | 11.53–12.71 | 17.29 | 16.96 | 17.80 | — |
| Native NSTextView, append into text storage and scroll to end | 9.41 | 16.36 | — | — | — |
| Custom NSView draws visible text | 4.56–4.78 | 5.50–5.65 | 2.38 | 2.36 | 0.90 |
| CATextLayer | 3.90 | 3.55 | 2.21 | 1.71 | 0.73 |
| No transcript rendering | 0.37–0.42 | 0.68 | 0.37 | 0.23 | 0.33 |

The layer consumed 6.6% of the main thread for normal prose, compared to about 40% on original main. The no-render control still reduced incoming updates and processed all normal metadata. Thus the low-level data path does not impose a 10+ ms floor. The faster drawing probes display only a bounded recent suffix, without Markdown, selection, history, accessible interactive rows or equivalent wrapping; they are not feature-equivalent benchmarks. The 130/s measurements reflect the existing batching, not one render per incoming event.

The native experiment source was removed from the working tree. Archived source is in `/tmp/oxperf/experiment/{CanvasTranscriptExperiment,PlainTranscriptExperiment}.swift`; the temporary observation hook and switch are described in its README and preserved in the built apps. The layer bundle is `/tmp/oxperf/experiment/layer/Ox.app`, with modes chosen using `open --env OX_TRANSCRIPT_EXPERIMENT=plain|canvas|layer|none`. The experiment harness is `/tmp/oxperf/experiment/bench.py`. Results are in `suite.log`, `canvas-suite.log`, and `layer-suite.log` there; screenshots are `/tmp/oxperf/run/experiment*.png`.

## Background sessions

Only the selected session has a rendered transcript. All session updates are still broadcast by the daemon and decoded by the connection; the store processes state and chat metadata before filtering transcript updates to selection. Background text deltas do not invalidate the selected transcript. Background status changes can still invalidate sidebar and menu views, and traffic/decoding consumes CPU.

Phase1 tested synthetic traffic to the combined build, using a stand-in daemon and read-only copied DB. Round-robin 575-event prose streams at 17/s/session; the 32 case uses all 32 existing unarchived nonselected sessions, the 100 case modifies only the synthetic listing to unarchive and detach 100 existing IDs. All starts and ends occur in synchrony, favoring batching. With selection, the same usual prose stream at 17/s interleaves with background streams. Window in background throughout.

| Scenario | Incoming events/s | Main CPU s / busy | Whole-process CPU s / busy | Final RSS MB |
| --- | ---: | ---: | ---: | ---: |
| Selected only | 17 | 7.17 / 21.1% | 7.67 / 22.6% | 160 |
| 32 background only | 544 | 0.30 / 0.8% | 2.69 / 7.9% | 162 |
| 32 background + selected | 561 | 7.00 / 20.6% | 9.55 / 28.1% | 169 |
| 100 background only | 1,700 | 0.33 / 0.7% | 6.22 / 18.4% | 166 |
| 100 background + selected | 1,717 | 6.87 / 20.2% | 13.26 / 39.0% | 170 |

Selected+100 main CPU per selected event 11.95 ms vs 12.47 selected only; no evidence of added selected-render cost. Screenshot confirms newest selected content. Whole-process CPU rises by 5.6 s across ~34 s with 100 background streams, consistent with decoding and filtering traffic. This does **not** establish zero UI cost for real independent sessions with staggered status/tool traffic or measure daemon/system-wide resource cost. No immediate protocol change justified for main-thread responsiveness; if real traffic makes total CPU costly, consider detailed-update subscriptions for selection and lightweight status updates for other sessions as a separate change. Logs and scenario files in `/tmp/oxperf/phase1/COMBINED.md`.

## Validation and open work

- `make test-kit`: 314 tests in 20 suites pass, `/tmp/oxperf/swiftui/test-kit.log`.
- `make build-mac`: succeeds, `/tmp/oxperf/swiftui/selected-build.log`.
- `make test-mac-ui ONLY=MacTranscriptTests`: 1 pass; `ONLY=MacComposerTests`: 1 pass, logs `mac-ui.log` and `mac-composer.log`. These cover resize/follow and Escape-to-stop.
- `make test-ios-ui ONLY=TranscriptTests`: 8 pass, including following, scrolling older history, reconnects and returning to the bottom. The command wrapper timed out after 300 s, but the test log ends with `TEST SUCCEEDED` and the result bundle exists. See `ios-ui.log` and `apple/build/ios-tests.xcresult`.
- The preceding test results are for the original checkpoint. Combined validation: `make test-kit` passed 317 tests in 20 suites (`/tmp/oxperf/window-growth-test-kit.log`); combined Mac release build succeeded. All 11 targeted UI tests passed: `MacTranscriptTests` (1, `/tmp/oxperf/window-validation-mac-transcript.log`), `MacComposerTests` (1, `/tmp/oxperf/window-validation-mac-composer.log`), shared iPhone `TranscriptTests` (8, `/tmp/oxperf/window-validation-ios-transcript.log`), and `PhoneTranscriptTests/testReturnsFromTheBackgroundAtTheNewestOutput` (1, `/tmp/oxperf/window-validation-ios-resume.log`). The last test specifically retests the original #481 background-resume failure (fixture POST timed out) and now passes.
- Manual validation with `make run-dev` completed on Mac and iPhone Simulator after the user repaired Accessibility permissions (`/tmp/oxperf/window-manual-run-dev.log`). Used an isolated dev workspace and a Markdown demonstration session (25 short paragraphs, 12-row table, highlighted Swift block). On both platforms verified opening at the newest output, scrolling to earlier paragraphs, jumping back to the bottom, syntax colors and selection of code and table text (drag on Mac; touch selection and Copy menu on iPhone). A subsequent live 50-paragraph turn left the scrolled-away Mac transcript at the same paragraphs while the iPhone followed progressively growing output and its final marker; the Mac jump returned to that marker. The long iPhone code lines overflow horizontally as expected, but a horizontal swipe with a table selection still active did not move them; horizontal panning was not independently verified. The dev stack was stopped afterward.
- PR-ready appearance screenshots: `/tmp/oxperf/window-manual-mac-code.png` (dark Mac, complete table and highlighted code) and `/tmp/oxperf/window-manual-phone-code.png` (light iPhone, highlighted code and lower table). Additional evidence in the same directory: `window-manual-{mac,phone}-{code,table}-selection.png`, `window-manual-mac-scrolled.png`, `window-manual-phone-history.png`, `window-manual-mac-before-stream.png`, `window-manual-mac-after-stream.png`, `window-manual-phone-after-stream.png`, and `window-manual-{mac,phone}-stream-end.png`. No PR or merge yet.
- The original potential tools regression: at 20/s, 19.3 ms/38.6% before, 25.0 ms/49.9% on the merged head. Hypothesis: #481's computed `Binding(get:set:)` in `DetailView` versus stable state. In `/tmp/oxperf/ab/ab.log`, the completed tool runs measured base 19.59, head 20.45, stable 20.15 ms. This does not establish the hypothesis; the prior full interleaved A/B was stopped. Current same-revision measurements already show improvement over main.
- Phase1 profiles and experiments above improve table and code; prose/tools remain at ~12.5/17.4 ms/event in the background, code ~14.8 at 40/s. The ordinary text target (<8 ms, ideally <4) remains unmet. Prioritize common graph/layout and CA commit costs, not parser/reducer work without fresh evidence. Preserve selection, exact layout, history, scrolling, accessibility and streaming highlighting. Use small probes with repeated alternate-build A/B; favor realistic stream rates and matched foreground/background windows. Code's remaining rich text resolution may require a different strategy, but incremental or split rendering must preserve wrapping, syntax and selection. Measure late-stream tails and input/interaction latency if feasible, rather than relying on app-update distributions alone.
- The adaptive following window does not shrink a previously enlarged capacity. Phase1 synthetic compact-history (300 completed tool rows) vs same history plus tall prose, then identical prose17 stream: compact 14.66/13.20 vs tall 12.33/12.12 ms/event (14% penalty on compact-start mean) and final RSS 174 vs 156 MB. Order compact/tall/tall/compact. This is suggestive, not a matched capacity ablation: start geometry and content differ, actual fitted count and late-only CPU not recorded. Quantify the effect before implementing shrink. A candidate design trims only while following, based on actual measured suffix heights, retaining at least 1.5 viewports and the platform minimum, with hysteresis so growing content/resize cannot oscillate; never trim held/extended history. First test whether simpler bounded shrink is sufficient without per-row geometry overhead. Retest long compact runs, resize, scrolling away during streaming and earlier-history reachability. Keep `Follow` behavior; lazy estimated heights are not automatically an improvement.
- Scratch detached worktree `/tmp/ox-ab` now points at `42deb45`; remove with `git worktree remove /tmp/ox-ab` once its baseline builds are no longer needed. Benchmark bundles and logs remain in `/tmp/oxperf`, outside Git.

## Reproduce the measurements

All local paths below are temporary-machine artifacts; they are not committed, and may disappear on a reboot or cleanup. The original handoff is `/tmp/oxperf/HANDOFF.md`.

- Stand-in daemon: `/tmp/oxperf/standin.py <socket> /tmp/oxperf/ox.db /tmp/oxperf/dump/max.get.json`. Send `stream <file> <rate>` to `<socket>.ctl`; requests and stream timestamps are logged to `<socket>.log`.
- Scenario files: `/tmp/oxperf/scen/{prose,list,table,code,tools}.jsonl`. The large fixture has 1,021 sessions and a long selected transcript. Scenario streams cover prose (575 lines), list (1,290), table (651), code (809), tools (605).
- Use the benchmark harness `/tmp/oxperf/run/bench_ab.py` with an explicit bundle path:

  ```sh
  cd /tmp/oxperf/run
  OX_APP=/private/tmp/oxperf/swiftui/base.app python3 bench_ab.py base-prose17 prose 17
  OX_APP=/private/tmp/oxperf/swiftui/selected.app python3 bench_ab.py candidate-prose17 prose 17
  ```

  The older `bench.py` assumes the first agent's worktree. The A/B harness measures main-thread and whole-process CPU, RSS, stream duration, catch-up and captures the window. It uses `ps -M` main-thread CPU counters, not wall-clock frame times. `OX_SAMPLE=1` in the harness's trailing `key=value` arguments records a sample. Validate the screenshot: low CPU from output not being displayed is not a win. Terminate each benchmark app when finished, not just the app instance matching the next build's executable path. Save and restore `com.kkestell.ox` defaults around a suite. Do not run `make` or UI tests during measurements; alternate builds and use repeated runs. `/tmp/oxperf/ab/ab.sh` has a quiet-machine check, and `/tmp/oxperf/coalesce/suite.sh` wraps the original scenarios.
- Launch flags: `open -g -n <app> --args --socket <sock> -select QJwHhp2r7vA -ApplePersistenceIgnoreState YES`. Window stays in background. Match processes by `/private/tmp/...`, not `/tmp/...`; otherwise the harness may fail to identify or clean up its app.
- Instruments: `xcrun xctrace record --template SwiftUI --attach <pid> --time-limit 45s --output <file>.trace --no-prompt`. Saving a 45 s trace took about six minutes and 1 GB. Export only `swiftui-update-groups` (~12 MB) and `time-profile` (~120 MB); `swiftui-updates` was 8.8 GB and `swiftui-causes` over 1 GB. In the time-profile export, the stack element is `<tagged-backtrace>`. Symbolicate Ox frames with `atos -o <app>/Contents/MacOS/Ox -l <load-addr>`; the load address is in the `<binary>` element. Pass `stdin=DEVNULL` to avoid hanging on an empty address list.
- Cheaper native stack sampling: `sample <pid> <seconds> 1 -file <path>`, then `/tmp/oxperf/run/tree.py <path> <minimum-busy-percent>`. The script expects `main-thread`; some modern macOS samples label it `Main Thread` instead. Sampling perturbs CPU results and coalescing, so collect profiles separately from performance measurements. Prefer Time Profiler running-main samples to infer CPU proportions.
- Phase1 harness `/tmp/oxperf/phase1/bench.py` uses a separate socket, exact app executable matching and exits its own app/stand-in. `bench-fg.py` drops `open -g` to activate the window; ask before foreground/pointer/keyboard takeover. Save/restore defaults around each suite and ensure cleanup on timeout; verify final plist values. Example combined run: `cd /tmp/oxperf/phase1; OX_APP=/private/tmp/oxperf/phase1/combined.app python3 bench.py compare-table table 40`. `bench-extra.py` accepts trailing `OX_GET=<snapshot>` and `OX_SCEN=<stream file>` for synthetic histories/traffic. Labels and full paths are recorded in phase1 reports.
- Practical frame-related profiling: use trailing `'OX_TRACE=Animation Hitches'` on phase1 bench, or `xcrun xctrace record --template 'Animation Hitches' --attach <pid> --time-limit 12s --output <file>.trace --no-prompt`. Export only `hitches-updates`, `hitches-frame-lifetimes`, `hitches`, `time-profile` via `xcrun xctrace export --input <file>.trace --xpath '/trace-toc/run/data/table[@schema="hitches-updates"]'` (substitute schema). Resolve XML `ref` attributes to the element with matching `id`, and filter CPU samples to Running and thread name Main Thread. `hitches-updates` and `hitches-frame-lifetimes` join on swap ID. These small exports provide wall-time distribution and CPU profiles without the huge SwiftUI tables. Record separately from clean benchmarks and inspect app/process coverage.
- **Storage warning:** phase1 ended with ~2.7 GiB free on Data (100% used by `df`). Avoid further large traces/exports/builds until space is restored. Some foreground prose/table raw traces were removed after preserving exports; combined foreground code trace is unexported. Prior `/tmp/oxperf/trace/swiftui-updates.xml` is 8.8 GB; consider deleting after retaining necessary original summaries/pickles. Do not assume the temp artifacts are permanent.

## Lessons from both sessions

Profile first, then set pass criteria from actual per-update CPU and frame behavior. Coalescing fixes backlog but is not itself cheap rendering. Implement small experiments directly and isolate one variable at a time. The original session spent most of five hours on orchestration and robustness changes before finding the rendering cost. Avoid lengthy agent pipelines for small experiments. Never interpret a busy-machine A/B or small single-run differences as a proven improvement; simulators, builds, Spotlight, trace exports and the user's installed Ox.app all affect measurements. Preserve required interactions and check scrolling behavior before shipping. The render-free floor and the native probes establish what is possible, not what SwiftUI with all its required features currently achieves.
