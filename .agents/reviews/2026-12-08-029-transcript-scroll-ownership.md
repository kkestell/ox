# Review transcript scroll ownership

## Scope and coverage

Reviewed the staged implementation of
[transcript scroll ownership](../plans/2026-12-08-022-transcript-scroll-ownership.md)
against [Milestone 3](../../docs/dev/web-ui/milestones/3-transcript.md#following),
including the decision dropping special handling of an unwitnessed upward
move, `AGENTS.md`, and the transcript and long-list policies in the web-client
architecture. No brief is linked. Traced the policy, the hook's measurement
and write paths, disclosure commits, session selection, reconnect and phone
Files navigation. No input listeners, intent deadlines or motion states remain.
The browser tests for opening, streaming, reader scrolling, button jumps,
remote output, disclosures, fitting content, reconnect and Files remain intact
apart from the intentionally replaced two-move rule.

For task 8, the existing single `writeTop` path records the accepted offset
synchronously; the row window can use that path for its offset correction in
its layout commit before ordinary observer measurements. This lets the ordinary
measurement distinguish the correction from a reader move without an input
listener or a second offset history. The unit tests already exercise a non-bottom
client write and a reader move before a write echo.

Gaps:

- Native iOS Safari is outside this review's scope. The work log reports the
  physical swipe and keyboard checks; this review uses headless mobile WebKit.
- The row window and its performance profile belong to task 8, not this change.

## Summary

| ID | Severity | Category | Fix   | Title                                              |
| -- | -------- | -------- | ----- | -------------------------------------------------- |
| F1 | Low      | Testing  | Fixed | Resize-clamp coverage while following was removed  |

## F1. Resize-clamp coverage while following was removed

Low · Testing · Fixed · `cmd/ox/web/src/follow.test.ts:61`

A viewport enlargement that clamps the scroll offset to the end must leave
following enabled without requesting a write. The prior opening test checked
this, a clamped scroll echo, and the subsequent pin on shrinking the viewport.
Its replacement checks growth and client-write echoes instead. The resize
cases check clamping while away, not the corresponding following state.
The implementation is correct but a regression that loses following on the
clamp would no longer be caught by that policy test.

### Fix

Extend the existing parameterized resize cases, before moving away, to check
height clamping and width rewrap while following, an unchanged repeat sample,
and pinning upon restoring the original viewport. Keep the existing away
assertions and jump. No production changes or separate fixture are needed.

## Checks run

- A small browser geometry check with Playwright Chromium and WebKit confirms
  that the measured top clamps to `scrollHeight - clientHeight` on enlargement,
  including fractional CSS content and viewport heights.
- From `cmd/ox/web`, `npm run lint` initially reported formatting in the changed
  test. Formatted that file; `npm run lint` and `npx vitest run` passed, 126 unit
  tests.
- `npx playwright test --workers=2 --max-failures=1 --output=/tmp/ox-offset-022-review/playwright`:
  80 passed, 10 platform skips, no retries. The production client build passed.
- Inspected `following.png` and `away.png` in both project results under
  `/tmp/ox-offset-022-review/playwright/transcript-following-*/`: the last
  passage is visible while following; the old passage and return button are
  visible while away.
- `git diff --check` and `git diff --cached --check`: passed.

## Verdict

F1 is fixed. No production defect or product decision remains in scope. The
reviewed design satisfies the remaining following rules and provides the
single recorded client-write path task 8 needs.
