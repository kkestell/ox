# Production performance budget review

## Scope and coverage

Reviewed the staged changes against `.agents/plans/2026-12-09-011-performance-budgets.md`, Milestone 7, and the architecture's long-list and measurement boundaries. Traced page isolation, workload arrangement, in-page timing, source pacing and render checks, aggregation, and failure reporting. Checked the reported baseline and verification artifacts rather than interpreting the displayed rounded numbers alone.

Gaps:

- Chromium cannot yet produce a valid calibration on this Mac. The controls establish interference independent of the client but do not isolate the underlying browser/display/OS scheduling cause. A control passing before and after a measurement also cannot exclude every transient disturbance during it.
- Neither the scope nor the implementation changes shipped UI behavior. The work stage already ran ordinary Playwright and the diagnostic transcript benchmark; this review did not repeat those checks.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | High | Correctness | Fixed | Frame scheduling interference masquerades as client budget misses |

## F1. Frame scheduling interference masquerades as client budget misses

High · Correctness · Fixed · `cmd/ox/web/bench/performance.spec.ts:70`, `cmd/ox/web/bench/report.ts:36`

Visibility is necessary but not sufficient for meaningful frame timing. The Chromium calibration had 66.7 ms stream and scroll medians, and the verification run missed every Chromium limit. The measurement clock includes the browser's waits for animation frames, so slow frame scheduling contaminates all five cases, including the two post-commit frames in the activation latency. Tuning Ox against those measurements risks optimizing code unrelated to the measured delay.

### Evidence

The raw baseline and verification frame distributions were dominated by multiples of 16.7 ms, including intervals of 66.7 and 83.3 ms. The separate production transcript diagnostic had the same 66.7 ms p95 with no observed long tasks. I ran a self-contained rAF loop on an otherwise empty data-URL page using the checkout's exact Playwright Chromium version, with the same viewport. The default headless shell returned 66.6 ms p50 and 66.7 ms p95 across 149 intervals (86 rounded to 67 ms), despite visible and focused document state. No Ox code was loaded. This reproduces the observed frame misses independently of any transcript update, layout, or stand-in delivery.

| Chromium configuration | Empty-page frame p95 (ms) |
| ---------------------- | -------------------------: |
| Default headless shell | 66.7 |
| Explicit background/occlusion disabling | 83.3 |
| Disable GPU vsync | 66.7 |
| Full Chromium, new headless | 66.7 |
| Headless shell, disable GPU | 66.6 |
| Headless shell, ANGLE Metal | 66.7 |
| Headless shell, disable frame-rate limit | 83.1 |
| Headed Chromium, two controls | 33.3, 33.3 |
| Headed Chromium, disable GPU | 33.4 |
| Headed Chromium, disable GPU compositing | 33.4 |

Installed Safari measured 18 ms p95 on an empty page. The tests ran serially. The M4 Max Mac was on battery, had 14 logical CPUs and a load average of about 4–5, and had two 60 Hz external displays. `pmset -g therm` reported no recorded thermal, performance, or CPU power warning. Other desktop applications and WindowServer were active. Disabling occlusion/background features did not remedy the failure; page visibility alone cannot prove an appropriate cadence. Headed mode improved the cadence but did not pass the 20 ms control. A GPU flag change or a move to headed Chromium is therefore not an established remedy. No claim is made that the client incurs no additional work or that these controls establish the precise underlying cause.

### Fix

Each repetition now records 120 consecutive frame intervals and visibility/error evidence on an empty page in the same browser, before and after the measured action. Both controls must pass the existing 20 ms frame ceiling. The controls are outside the timed window. A failed control writes diagnostic evidence, contributes no valid measurement, and makes the aggregate entry invalid; valid slow actions still count as misses rather than being retried. The report tests cover the control threshold and visibility failure.

The unsupported Chromium calibration and its derived limits have been withdrawn, not raised or recalibrated against a later slow run. The milestone preserves the initial observations as historical data and records the required first valid calibration. Safari's measured limits remain fixed. A successful Chromium run before establishing limits will report `NO LIMIT`, not silently accept performance. The original verification artifacts are retained in `.state/web-profile-initial-verification/`, the initial calibration in `.state/web-profile-baseline/`, and the corrected gate run in `.state/web-profile/`.

## Checks run

- Empty-page rAF control experiments: Chromium headless, full headless, headed, alternate flags, and installed Safari; results above.
- `make profile-web` once with the corrected controls: all 15 Chromium repetitions failed before loading Ox (empty-page p95 range 50–83.4 ms). All 15 Safari repetitions passed both controls and their workload checks. Matrix had five `INVALID` Chromium rows and five `PASS` Safari rows (medians 79, 17, 17, 56, 95 ms for session, stream, scroll, sidebar, files). Make exited 2; the expected environment failure was not retried. All 30 repetitions have evidence.
- `make lint-web`: passed.
- `npx vitest run` in `cmd/ox/web`: 227 tests passed.
- `make format-docs` and `git diff --check`: clean.

## Verdict

F1 fixes the gate's false attribution. Safari measurements are usable; Chromium measurements are not. Establish a healthy Chromium measurement environment and freeze its valid calibration before tuning the client against its budgets. The performance milestone cannot claim both browser calibrations complete yet.
