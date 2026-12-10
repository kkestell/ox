# Send a replacement instruction after Stop

## Scope and coverage

Reviewed the staged changes for `.agents/plans/2026-12-10-002-send-after-stop.md`: the composer, session detail and sidebar menu changes in `cmd/ox/web/src`, their unit and Playwright tests, the deterministic and live Stop tests in `internal/server`, and the user and protocol docs. Traced the daemon's `sendPrompt`, `setPaused`, `familyChangedLocked` and `deliverReports`, the client's `eligible`, `beginComposer`, `beginConfigure` and `sessionAction`, and the stand-in's `session/send` and `session/resume`. The plan links no brief. Checked the code against the plan's Decisions and the pause rules in `docs/dev/architecture.md`.

Gaps:

- The iPhone Simulator keyboard check was not repeated; the review changed no client code.

## Summary

| ID | Severity | Category | Fix   | Title                                                         |
| -- | -------- | -------- | ----- | ------------------------------------------------------------- |
| F1 | Low      | Testing  | Fixed | Live test drains a stale prompt far from the check it protects |

## F1. Live test drains a stale prompt far from the check it protects

Low · Testing · Fixed · `internal/server/live_stop_test.go:238`

`TestLiveStopContract` added `wait(child, agent.UpdatePrompt)` between the shell approval and its answer. It consumes the shell command's leftover `prompt` update so that, a dozen lines later, `wait(child, agent.UpdatePrompt)` after the replacement send finds the replacement's prompt instead of the stale one. The dependency between the two lines is invisible, and the test already has a `send` helper that forgets the child's stale updates before sending. The forget is safe here: nothing earlier from the child is checked after the send, and the parent's held report is untouched.

### Fix

Removed the extra wait and sent the replacement with `send(child, replacement)`.

## Checks run

- Mutation: in `sendPrompt`, delivering held reports before the user's input fails `TestStopPausesSession` at the replacement-first check. Moving `setPaused(false)` ahead of `deliver` does not, because the release posts report delivery as a later operation on the session goroutine; the order is structural. Removing `paused` from `readyLocked` also fails the test. All mutations reverted.
- `make test-go` passed.
- `OX_LIVE=1 go test -race -count=1 -timeout=10m -overlay=.state/paused-send/live/overlay.json -run '^TestLiveStopContract$' -v ./internal/server`, with the fix applied to the overlay copy: Pi `openai/gpt-6.1-terra`, Claude Code `claude-sonnet-5-5` and Ur `deepseek/deepseek-v4.1-flash-1017` passed.
- `npm run lint`, `vitest run` (244 passed), and Playwright `composer.spec.ts` and `sidebar.spec.ts` on desktop and phone (54 passed).

## Verdict

The change delivers the plan: Stop leaves the editor usable, a replacement goes out as a single `session/send` and reaches the harness before held reports, Resume moves to the session menu, and Unarchive remains the only overlay. The deterministic test catches reordering and a pause that does not hold reports. F1 was a test-clarity fix only.
