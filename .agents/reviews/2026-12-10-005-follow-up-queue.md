# Follow-up queue review

## Scope and coverage

Reviewed the staged change for `.agents/plans/2026-12-10-004-follow-up-queue.md`:
the daemon's follow-up FIFO, RPCs, projection, image lifetime, handoff and Stop
(`internal/server/followups.go`, `lifecycle.go`, `methods.go`, `session.go`),
the web client's protocol, store, calls, composer rules, `Composer`,
`FollowUps` and `Attachments` components, the stand-in in
`scripts/screenshots.py`, the Go, Vitest and Playwright tests, and the user and
developer docs. Traced handoff against each harness's `Idle`, `Send` and
`Interrupt`, report delivery's readiness check, archive and park, and the
client's load, refresh and notification handling. No brief is linked; the plan's
Decisions were the reference.

Gaps:

- Live tests were not rerun. The review's daemon change removes guards that
  no reachable state satisfies, and `make test-go` covers the handoff and Stop
  paths with the fake harness. The work log records the live run with
  Sonnet, GPT-6.1 Terra and DeepSeek.
- The iPhone Simulator check and screenshots were not repeated.

## Summary

| ID | Severity | Category    | Fix   | Title                                                         |
| -- | -------- | ----------- | ----- | ------------------------------------------------------------- |
| F1 | Low      | Correctness | Fixed | Option+Return does nothing where Queue is not offered         |
| F2 | Low      | Simplicity  | Fixed | Handoff and enqueue repeat checks that no reachable state hits |

## F1. Option+Return does nothing where Queue is not offered

Low · Correctness · Fixed · `cmd/ox/web/src/Composer.tsx:146`

The desktop message box called `queue?.()` for every Option+Return. Where Queue
is not offered, such as an idle or parked session or a new-session draft,
`queue` is undefined, so the key was swallowed after `preventDefault`: the
message neither sent nor queued. Before this change Option+Return sent like
Return.

### Evidence

Added a desktop step to the Playwright test "restores a queue request that
reaches the session after its turn ends": after the session turns idle and
Queue disappears, Option+Return must send. With the original line, the test
timed out waiting for `session/send`.

### Fix

Option+Return queues only when Queue is offered and otherwise sends:
`if (event.altKey && queue) queue(); else onSend();`.

## F2. Handoff and enqueue repeat checks that no reachable state hits

Low · Simplicity · Fixed · `internal/server/lifecycle.go:184`, `internal/server/followups.go:44`

`settle` handed off only when `!sess.paused && r.stop == nil`, but the queue is
empty whenever either is false: `session/queue_follow_up` refuses while paused or
stopping, and `interrupt`, the only code that pauses or opens a Stop window,
clears the queue in the same operation. `queueFollowUp` also refused archived
sessions, which archive has already stopped and parked, so its `phaseRunning`
check refuses them first.

### Fix

`settle` hands off on `len(r.followUps) > 0 && r.agent.Idle()`. `queueFollowUp`
refuses on `!ok || sess.paused || r.stop != nil || !working(sess.state)`, which
also reuses the existing `working` helper.

## Checks run

- `make test-go` before and after the fixes: lint clean, all packages pass with
  `-race`.
- `make test-web` before and after the fixes: types and lint clean, 248 Vitest
  tests and 179 Playwright cases pass, 19 layout-specific cases skipped.
- `npx playwright test tests/composer.spec.ts -g "restores a queue request"`:
  fails on desktop with the original Option+Return line, passes on both
  projects with the fix.

## Verdict

The follow-up queue delivers the plan: a separate session-owned FIFO, editable
by ID until handoff, handed off one item at a time when the harness is idle,
behind configuration and direct input, and cleared by Stop and process exit.
F1 restored Option+Return's send where Queue is not offered, and F2 removed
dead guards. Both are fixed.
