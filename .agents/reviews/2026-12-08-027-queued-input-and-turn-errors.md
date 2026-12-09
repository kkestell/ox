# Queued input, prompt images, and turn errors

## Scope and coverage

Reviewed the staged implementation against [the plan](../plans/2026-12-08-020-queued-input-and-turn-errors.md), milestone 3's row requirements, the transcript architecture, and `AGENTS.md`. Traced input acceptance, uptake, cancellation, image storage and delivery, history replay, request-scoped snapshot replacement, row identity and disclosures, and turn boundaries through the daemon's wire payloads and the client. Checked the scene's history compiler and image fixture as well as the changed unit and browser tests.

The `parity-queued` scene gains only the second queued item's message ID. Its text, attribution, image and order are unchanged; both queued inputs render in the new client. The reference uses a larger thumbnail inside the prompt bubble, whereas the approved plan puts a capped attachment strip below the bubble. Full visual comparison, transcript following and composer placement are deferred to their respective milestone tasks, not changes to this scene's data.

Gaps:

- No live harness or new Simulator Safari run; there are no daemon changes. The work log records the Simulator Safari verification of the attachment strip. This review independently inspected Chromium and WebKit captures on both widths and color schemes.
- No long-transcript profile or full milestone scene comparison; those are outside the reviewed plan.

## Summary

No findings.

## Checks run

- In a detached worktree of the base revision, installed dependencies with `npm ci`, copied the changed projection test file, and ran `npx vitest run src/transcript.test.ts -t 'keeps pending input separate|settles unfinished calls at'`. The new queue case failed because the projection had no queue; all four added failing-turn or exit-reason cases failed because the error row was absent. The three existing boundary cases passed. Removed the detached worktree.
- `make compare ONLY=parity-queued`: captured desktop and phone in light and dark. The initial captures begin at the top of the transcript, before following is implemented. Used the same comparison helper with an in-memory scroll action to capture the bottom without changing the scene. Inspected `.state/compare/parity-queued/bottom-{desktop,phone}-{light,dark}.png`; the pending prompt, decoded gradient image, and pending message appear in order and faded together, with the thumbnail beneath the prompt.
- From `cmd/ox/web`, `npm run lint`, `npx vitest run`, and `npx playwright test`: passed (119 unit tests, 78 browser tests, 10 platform skips). No WebKit page-creation stall.
- `git diff --check` and `git diff --cached --check`: passed.

## Verdict

The staged change satisfies the plan. No findings, fixes or product decisions required. The scene retains its content and intended queued state.
