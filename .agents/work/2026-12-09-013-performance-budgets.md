# Production interaction budgets

## Plan

`.agents/plans/2026-12-09-011-performance-budgets.md`

## Summary

`make profile-web` measures five production interactions in pinned Chromium and installed Safari. The first 30 valid samples set ten fixed limits. No client code changed. The [baseline](../../docs/dev/web-ui/milestones/7-performance.md#production-baseline) names two misses; the independent gate run exposed five.

## Decisions

- Both browsers reached 1200×660 CSS pixels. Keep their actual device scales (Chromium 1, Safari 2) in the evidence rather than claiming identical displays.
- The production scroll check validates a newly visible passage and the return-to-bottom button against their clipping regions. A smoke test exposed that the document body's rectangle is not the fixed app's viewport.

## Checks run

- `make test-web` — lint, type check and 226 unit tests passed; ordinary Playwright: 150 passed, 16 layout-inapplicable skips.
- `make profile-transcript` — all four production/profiling diagnostic passes retained exact fragment and Markdown checks. Production Chromium also measured 66.7 ms frame p95 with no observed long tasks.
- `make format-docs` and `git diff --check` — clean.

## Manual verification

On the Mac, enable **Safari → Settings → Developer → Allow remote automation**. `make profile-web` runs against isolated automation windows, one sample at a time; leave Safari visible. The initial preflight correctly refused to run without that user-enabled setting. No simulator or visual check: no client UI changed.

The first matrix was collected before defining limits (`NO LIMIT`, nonzero). This checkout retains those raw artifacts in `.state/web-profile-baseline/`. A single independent `make profile-web` with the frozen limits produced 30 valid `result.json` files and all ten verdicts in `.state/web-profile/matrix.json`; Playwright returned 1 and Make returned 2. No miss was rerun or used to recalibrate.

| Frozen gate, median ms | Session | Stream p95 | Scroll p95 | Sidebar | Files |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium, all miss | 130.2 / 90 | 66.7 / 20 | 66.8 / 20 | 107.3 / 60 | 168 / 165 |
| Safari, all pass | 64 / 80 | 18 / 20 | 18 / 20 | 63 / 75 | 102 / 120 |

## Follow-up work

Investigate Chromium's frame cadence and activation variance before tuning the client. The gate measures what the page experienced, not which subsystem caused the misses.
