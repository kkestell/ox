# Session messages review

## Scope and coverage

Reviewed the staged implementation of `.agents/plans/2026-12-08-019-session-messages.md`, its work log, and the affected daemon, protocol, history projection, and rendering callers against milestone 3 and `docs/dev/architecture.md`. The user's subsequent decision, recorded in the milestone, replaces the plan's first Decision: record the sender's child name at send time, absent for a top-level sender, and display that name or the recorded label instead of the raw ID.

Traced both `send_message` and `create_session` through `messageInput`, including the existing `create_top_level_session` path. All production assignments of `FromLabel` in messages, turn reports, and drop notices also assign `FromName` from the immutable child metadata. `Input.Update` passes both through the queued, taken, and cancelled updates; the tracker and held-input snapshot retain the original input, and history stores the taken update as JSON. The client derives received rows from that attribution and successful sent rows from retained tool input and catalog identity, resolving recipient labels at render time. The open-message scene retains the recorded title and selects only the expandable heading by role, leaving the static report with the same title alone.

Gaps:

- Did not drive real harness processes or independently repeat the work log's Simulator interaction. Inspected its open-scene capture instead.
- Full visual comparisons, queued rows, and transcript following remain milestone work outside this change.

## Summary

No findings.

## Checks run

- In a temporary detached worktree at `3c31ad13`, installed dependencies using `npm ci` and applied the staged web test changes. The focused Vitest run failed the four changed/new behavioral cases as expected: catalog message recognition, valid create input, received history projection, and changed send continuations. The new message Playwright case failed on both projects at the first missing received row, as expected. The new Go wire test uses the newly added `FromName` field and cannot build against the base. Removed the temporary worktree.
- `make test-go` — passed, including the production build, Go lint, and race suite.
- `npm run lint` and `npx vitest run` in `cmd/ox/web` — passed; 114 unit tests.
- `npx playwright test --output=/tmp/ox-review-019-browser` in `cmd/ox/web` — 78 passed, 10 skipped; message interaction passed in both Chromium and WebKit. Inspected the new open-state screenshots at desktop and phone widths and the work log's `/tmp/ox-019-sim/open.png` against the scene's reference content.
- `git diff --cached --check` — passed.

## Verdict

The staged change delivers the session message rows and the revised attribution decision. No fixes or product decisions are required.
