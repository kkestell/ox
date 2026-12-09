# Review transcript following

## Scope and coverage

Reviewed the staged implementation of
[transcript following](../plans/2026-12-08-021-transcript-following.md) against
[Milestone 3](../../docs/dev/web-ui/milestones/3-transcript.md#following), the
web-client architecture and `AGENTS.md`. Traced the mounted transcript's
lifetime through selection, reconnect, phone Files navigation, disclosure
commits, input events, scroll events and size observations. Reviewed the
policy and browser tests and the architecture update. There is no linked brief.

Gaps:

- Native iOS Safari verification, including the status-bar gesture and software
  keyboard, is outside this review's scope and is handled separately. This
  review checks Chromium and headless mobile WebKit.
- The long-list rendering policy and profiling belong to a later task.

## Summary

| ID | Severity | Category    | Fix   | Title                                               |
| -- | -------- | ----------- | ----- | --------------------------------------------------- |
| F1 | Medium   | Correctness | Fixed | Concurrent content growth overrides reader movement |

## F1. Concurrent content growth overrides reader movement

Medium · Correctness · Fixed · `cmd/ox/web/src/follow.ts:25`, `cmd/ox/web/src/useTranscriptFollow.ts:102`

When the reader starts scrolling during a streamed reply, the scroll event
can measure both a new offset and a changed content height. The content
change branch ran before the reader-motion branch and pinned the view back
at the end, despite the reader having moved it upward. Size-observer delivery
could likewise see the movement before a scroll event and pin instead of
recognizing the active input intent.

### Evidence

The momentum cases in `follow.test.ts` now deliver reader motion together
with a small content growth. Before the fix both failed: instead of leaving
an offset of 799 untouched, the policy requested a write to 801. A subsequent
content change could therefore continue pinning instead of yielding to
momentum.

### Fix

Classify a witnessed change in offset beyond the browser's expected clamped
previous offset as reader motion before ordinary size changes. Both scroll
and observer samples carry active input intent. Extend the existing resize
cases to check that clamping with unused input intent still preserves the
away state, including on a later scroll-end event. No new observers or
per-row measurements are needed.

## Checks run

- `npx vitest run src/follow.test.ts` (before the fix): both modified momentum
  cases failed as expected.
- From `cmd/ox/web`, `npm run lint` and `npx vitest run`: passed, 126 unit tests.
- `npx playwright test --workers=4 --max-failures=1 --output=/tmp/ox-021-review/playwright`:
  passed, 80 tests and 10 platform skips, including the production client build.
- Inspected the `following.png` and `away.png` screenshots from the long
  transcript interaction in both browser projects under
  `/tmp/ox-021-review/playwright/transcript-following-*/`: the last passage is
  visible when following, and the return arrow is visible while reading the
  first passage.
- `git diff --check`: passed.

## Verdict

F1 is fixed and protected by the existing policy tests. No product decision is
needed. The reviewed implementation and browser tests satisfy the plan's
following rules within the stated coverage.
