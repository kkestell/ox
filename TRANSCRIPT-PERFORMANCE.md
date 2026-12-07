# Transcript performance handoff

This is the consolidated investigation record from two performance sessions. The branch `transcript-performance` keeps the SwiftUI transcript, including Markdown, selection and scrolling. The native rendering experiments are measurement probes, not proposed replacement UI. The current implementation is a checkpoint, not the end of the optimization work.

## Target and current result

A normal streaming turn originally kept the Mac main thread about 38–40% busy at 17 incoming updates/s, with roughly 22–24 ms of main-thread CPU per update. Aim for under 8 ms, preferably under 4 ms for ordinary text. A 60 Hz frame is 16.7 ms; a 120 Hz frame is 8.3 ms. CPU averages per incoming update are not frame-duration measurements or worst-case latency, particularly when updates are coalesced.

Latest alternating-build A/B against `42deb45` (same machine, release builds, same recorded streams, selected session in a background window, no additional throttling):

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
- `apple/Sources/OxKit/Window.swift`: Mac following window begins with 12 rows, expanding to fit 1.5 viewports when more rows are available. iPhone starts at 200. Earlier history still loads in 200-row steps; exact eager layout avoids the estimated-height scroll bugs of lazy layout. A size-change bottom anchor and `Follow` keep scrolling behavior. Avoid writing unchanged follow/window state in geometry callbacks.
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

Only the selected session has a rendered transcript. All session updates are still broadcast by the daemon and decoded by the connection; the store processes state and chat metadata before filtering transcript updates to selection. Background text deltas do not invalidate the selected transcript. Background status changes can still invalidate sidebar and menu views, and traffic/decoding consumes CPU. The claim that 100 other streaming sessions have no UI cost is untested and should not be made. Measure that case; if the traffic cost matters, consider detailed-update subscriptions for selection and lightweight status updates for other sessions as a distinct protocol change.

## Validation and open work

- `make test-kit`: 314 tests in 20 suites pass, `/tmp/oxperf/swiftui/test-kit.log`.
- `make build-mac`: succeeds, `/tmp/oxperf/swiftui/selected-build.log`.
- `make test-mac-ui ONLY=MacTranscriptTests`: 1 pass; `ONLY=MacComposerTests`: 1 pass, logs `mac-ui.log` and `mac-composer.log`. These cover resize/follow and Escape-to-stop.
- `make test-ios-ui ONLY=TranscriptTests`: 8 pass, including following, scrolling older history, reconnects and returning to the bottom. The command wrapper timed out after 300 s, but the test log ends with `TEST SUCCEEDED` and the result bundle exists. See `ios-ui.log` and `apple/build/ios-tests.xcresult`.
- Manual `make run-dev` validation on both platforms and PR screenshots still outstanding. No PR or merge yet. This branch is a committed checkpoint at the user's request, not a declaration of readiness.
- The original #481 iPhone background-resume failure (`PhoneTranscriptTests/testReturnsFromTheBackgroundAtTheNewestOutput`, fixture POST timed out) has not been specifically retested here. The eight passing tests are the shared `TranscriptTests`, not `PhoneTranscriptTests`.
- The original potential tools regression: at 20/s, 19.3 ms/38.6% before, 25.0 ms/49.9% on the merged head. Hypothesis: #481's computed `Binding(get:set:)` in `DetailView` versus stable state. In `/tmp/oxperf/ab/ab.log`, the completed tool runs measured base 19.59, head 20.45, stable 20.15 ms. This does not establish the hypothesis; the prior full interleaved A/B was stopped. Current same-revision measurements already show improvement over main.
- Profile the SwiftUI candidate at 17/s and especially table, code and tool workloads. Existing detailed Instruments trace was prose only; later `sample` captures are less precise. Table Grid and code highlighting/rendering may need different strategies; measure rather than assuming their relative costs. Seek ways to preserve text selection and scroll behavior while reducing layout/graph bookkeeping, rather than just throttling more. Measure frame-time distribution in addition to CPU averages, and test foreground and background windows.
- Adaptive window currently grows as necessary but does not shrink a previously enlarged following window. Examine long short-row runs, resizing, and scrolling away during long streams. Keep behavior consistent with the existing `Follow` rules; a return to lazy estimated heights is not automatically an improvement.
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
- Cheaper native stack sampling: `sample <pid> <seconds> 1 -file <path>`, then `/tmp/oxperf/run/tree.py <path> <minimum-busy-percent>`. The script expects `main-thread`; some modern macOS samples label it `Main Thread` instead. Sampling perturbs CPU results, so collect profiles separately from performance measurements.

## Lessons from both sessions

Profile first, then set pass criteria from actual per-update CPU and frame behavior. Coalescing fixes backlog but is not itself cheap rendering. Implement small experiments directly and isolate one variable at a time. The original session spent most of five hours on orchestration and robustness changes before finding the rendering cost. Avoid lengthy agent pipelines for small experiments. Never interpret a busy-machine A/B or small single-run differences as a proven improvement; simulators, builds, Spotlight, trace exports and the user's installed Ox.app all affect measurements. Preserve required interactions and check scrolling behavior before shipping. The render-free floor and the native probes establish what is possible, not what SwiftUI with all its required features currently achieves.
