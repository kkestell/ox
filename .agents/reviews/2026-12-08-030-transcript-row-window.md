# Review transcript row window

## Scope and coverage

Reviewed the staged implementation of
[the transcript row window](../plans/2026-12-08-023-transcript-row-window.md)
against [Milestone 3](../../docs/dev/web-ui/milestones/3-transcript.md),
`AGENTS.md`, and the transcript and long-list policies in the web-client
architecture. No brief is linked. Traced the retained range through opening,
appends, older-row admission, shorter history replacement and reconnect; the
scroll writer through disclosure, resize, image loading, reader motion, jump
and Files navigation. The reversed scroller keeps normal DOM reading order and
retains the passage on prepends without a scroll write.

Gaps:

- Native momentum scrolling in iOS Simulator Safari was checked in the
  [work log](../work/2026-12-08-023-transcript-row-window.md). This review
  exercises desktop Chromium and phone WebKit, not the simulator itself.
- The final streaming performance profile belongs to the next milestone task.

## Summary

| ID | Severity | Category    | Fix   | Title                                                        |
| -- | -------- | ----------- | ----- | ------------------------------------------------------------ |
| F1 | Medium   | Correctness | Fixed | Concurrent growth undoes a reader's return to the bottom      |
| F2 | Low      | Testing     | Fixed | Two long-history tests repeat the opening and away-state setup |

## F1. Concurrent growth undoes a reader's return to the bottom

Medium · Correctness · Fixed · `cmd/ox/web/src/follow.ts:19`

A scroll and a streamed reply can change the offset and the leading row's
distance from the end in the same measurement, regardless of whether the
scroll or resize observer fires first. The policy recognized the offset change
as reader movement but then applied the full layout correction to it. Even if
the reader had reached offset zero, growth of more than 8px caused the view to
write a negative offset and remain away. A concurrent upward scroll could also
produce an extra write during native momentum. The previous scroll-ownership
rule and the plan give a measured reader move priority over ordinary layout
changes.

### Evidence

Extended the existing motion case in `follow.test.ts` with a return to zero
observed alongside 40px of growth, followed by movement away with another
40px of growth. Before the fix the first assertion failed: the policy returned
`{ write: -40, show: true }` instead of `{ write: undefined, show: false }`.

### Fix

On an ordinary measurement with a witnessed reader move, classify following
from the measured offset, without requesting a write. Keep the existing
position compensation for stationary readers, disclosure commits and reveal.

## F2. Two long-history tests repeat the opening and away-state setup

Low · Testing · Fixed · `cmd/ox/web/tests/transcript.spec.ts:171`

Both tests use the expedition scene, open the queue at the bottom, move away
and stream below the reader. Only the keyboard PageUp gesture distinguishes
the shorter case. The longer case already reaches the same state for its
subsequent admission, image, cancellation and return checks.

### Fix

Move the native PageUp gesture and its streaming assertions into the longer
case immediately after opening. Preserve its distinct later streaming update
and stationary-header assertions. Remove the separate shorter case.

## Checks run

- `npx vitest run src/follow.test.ts`: before F1's fix, the added return-to-end
  assertion failed with the incorrect write and following flag.
- From `cmd/ox/web`, `npm run lint` and `npx vitest run`: passed, 128 unit tests.
- `npx playwright test --workers=2 --max-failures=1 --output=/tmp/ox-window-023-review/playwright`:
  82 passed, 10 platform skips, including the production client build.
- Inspected `window-open.png` and `window-retained.png` for both projects in
  `/tmp/ox-window-023-review/playwright/transcript-long-history-*/`. The first
  shows the live report and queue at the bottom; the second shows the expanded
  station header amid the older rows and the return button.
- `git diff --check` and `git diff --cached --check`: passed.

## Verdict

F1 and F2 are fixed. No product decision remains. The retained-window design
meets the long-history requirements within the stated coverage.
