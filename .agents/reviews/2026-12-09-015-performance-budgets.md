# Chromium performance metric follow-up review

## Scope and coverage

Reviewed the staged gate against `.agents/plans/2026-12-09-011-performance-budgets.md`, the long-list measurement boundary in `docs/dev/architecture.md`, Milestone 7, and especially the replacement for F1 of `2026-12-09-014-performance-budgets.md`. Traced each of the five Chromium metrics to its measurement window, aggregation, and workload verification, and checked the recorded limits against the calibration rule and raw samples. Safari's original calibration is retained.

Gaps:

- Main-thread CPU time is not field INP, end-to-end relay latency, or frame cadence. CPU time per fragment or step detects aggregate work regressions, not isolated dropped frames. Actual frame cadence can influence batching and therefore the amount of work performed, but the counter does not charge the idle time between frames. It also includes renderer and measurement overhead, not just React. Safari's latency and cadence budgets and Chromium's raw timing evidence complement these limits.
- No shipped UI changed. Ordinary UI tests and visual checks were outside this follow-up; the initial work ran the ordinary test suite.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | High | Correctness | Fixed | Chromium ignores short work and still charges frame-clock waits |

## F1. Chromium ignores short work and still charges frame-clock waits

High · Correctness · Fixed · `cmd/ox/web/bench/report.ts:51`, `cmd/ox/web/bench/performance.spec.ts:90`

The LoAF replacement for the previous review's F1 removes the direct frame cadence budget but only observes work attributed to frames exceeding 50 ms, and omits scripts under 5 ms. Stream and scroll can do substantial additional work spread across short frames without contributing anything to their budget. Even a frame containing the same amount of client work can enter or leave the measured population depending on browser scheduling. The matrix explicitly accepts an empty observation as zero work and can freeze a zero budget. Meanwhile, each activation adds wall-clock time to the DOM commit, which can include frame scheduling and relay waits, to the thresholded post-commit work. It therefore still does not isolate renderer work; short post-commit rendering can be omitted entirely.

### Evidence

The former report tests explicitly required an empty long-frame array to yield zero streaming/scrolling work and permitted a zero budget to pass. In the pinned headless Chromium, a blank page with a LoAF observer executed 20 short bursts of busy JavaScript (4 ms each, separated by 25 ms timers). CDP reported 78.533 ms of main-thread CPU time and the observer reported zero long frames. The old stream or scroll calculation returns zero for those observations. The activation implementation directly subtracts page clock timestamps; it cannot distinguish waiting to run from work done.

### Fix

Use the existing CDP Performance counter reader with an explicit `threadTicks` domain for Chromium production budgets. Keep the separate transcript diagnostic's `timeTicks` domain unchanged. Read before and after the workload, including two animation frames after its endpoint to allow rendering to complete. The `TaskDuration` delta includes short tasks, script, rendering and other renderer main-thread CPU work without charging idle frame or relay waits. The session, sidebar and folder measure total CPU time; stream and scroll divide by their fixed acknowledged fragment and scroll-step counts. Missing, nonfinite or zero time is invalid. The raw counter breakdown and wall-clock measurements remain in the artifacts. Move the distant-row and final content validations outside the counter window; retain all workload eligibility checks. Safari still budgets activation latency and nearest-rank frame p95 with empty-page controls.

This changes what the Chromium metric measures, so its previous numbers cannot set limits. Collected a new first calibration with all five Chromium limits absent and froze the limits before running the gate. Verified all ten limits against the raw baseline medians, using 120% headroom rounded up to 5 ms for activation, 0.1 ms for per-fragment/step CPU work, or 1 ms for Safari cadence, capped as documented. The tighter rounding for CPU work preserves meaningful regression headroom on the smaller per-operation units. The original LoAF limits also matched their stated rounding rule on the recorded medians; the defect was the metric, not the arithmetic.

| Browser | Scenario | Raw baseline median (ms) | Frozen limit (ms) | Independent verification median (ms) |
| ------- | -------- | -----------------------: | ----------------: | -----------------------------------: |
| Chromium | Session | 25.506 | 35 | 27.492 |
| Chromium | Stream | 2.413370833 | 2.9 | 2.385158333 |
| Chromium | Scroll | 1.838725 | 2.3 | 2.002241667 |
| Chromium | Sidebar | 33.567 | 45 | 33.745 |
| Chromium | Files | 54.591 | 70 | 55.053 |
| Safari | Session | 64 | 80 | 80 |
| Safari | Stream | 18 | 20 | 17 |
| Safari | Scroll | 18 | 20 | 18 |
| Safari | Sidebar | 62 | 75 | 52 |
| Safari | Files | 96 | 120 | 84 |

The milestone records the three baseline samples per case and the updated metric and ceiling rules. The raw CPU calibration is in `.state/web-profile-cpu-baseline/`, the original Safari calibration in `.state/web-profile-baseline/`, the preceding LoAF gate in `.state/web-profile-loaf-verification/`, and the final independent verification in `.state/web-profile/`. No valid miss was rerun or used to recalibrate.

## Checks run

- Blank-page short-task experiment: 78.533 ms thread CPU time, zero LoAF entries.
- `npx vitest run` in `cmd/ox/web`: 228 tests passed, including normalization by fixed workload and rejection of zero/malformed CPU deltas.
- `npx playwright test -c bench/performance.config.ts --project chromium` in `cmd/ox/web`: 15 valid Chromium samples. Expected nonzero reporter exit because the Chromium limits were absent and Safari deliberately not run during Chromium calibration.
- `make profile-web` with frozen limits: all 30 repetitions valid, all ten budgets pass, exit zero. Table above uses those medians.
- `make profile-transcript`: four diagnostic tests passed, including the existing production and React profiling builds.
- `make lint-web`, `make format-docs`, and `git diff --check`: clean.

## Verdict

F1 is fixed. Each Chromium budget captures CPU work regardless of whether a long animation frame occurs, with the same production workload as Safari. The checked-in baseline values and limits match the documented rule, and the independent full matrix meets every budget. The two engines measure different quantities deliberately; a passing CPU budget does not establish smooth animation or end-to-end latency on Chromium.
