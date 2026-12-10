# Review: Stop attribution and pause

## Scope and coverage

Reviewed all staged changes against `.agents/plans/2026-12-09-012-stop-attribution-and-pause.md`, the work log, and the user's subsequent decision to use the archived composer overlay for every paused session, preserving the draft and sending no prompt on Resume. Traced the session goroutine, harness interrupt callbacks, result history, store flags, MCP message acceptance, report delivery and drop notices, and the web client's session notifications and composer actions. The user-approved overlay departure takes precedence over the original plan.

Gaps:

- Real-harness live tests were not run. Attribution during a Claude result/interrupt race was checked with the existing stream-protocol stand-in, not the live model.
- Web visual verification and browser tests from Work were not repeated. The review made no web changes.

## Summary

| ID | Severity | Category | Fix   | Title                                             |
| -- | -------- | -------- | ----- | ------------------------------------------------- |
| F1 | Medium   | Testing  | Fixed | Attribution regression misses the Stop/result race |

## F1. Attribution regression misses the Stop/result race

Medium · Testing · Fixed · `internal/server/report_test.go:204`

The previous spontaneous-abort test follows a completed Stop whose callback has already returned. It cannot detect an attribution window that incorrectly remains open after the first result while the interrupt acknowledgement is pending. Nor does it check the transcript's new unknown-cause branch. A natural result must retain its reply, and a separate later interruption must not acquire the first turn's Stop attribution.

### Evidence

Claude publishes each substantive result before the idle state settles pending interrupt callbacks (`internal/claude/agent.go`, `internal/claude/prompt.go`). Claude may publish a result from another automatic turn before idle. The server's first-result clearing of `phaseRunning.stop` is therefore significant, independently of the callback's cleanup. The staged fake-harness regression exercises callback completion, but cannot reach this sequence.

### Fix

Added a protocol stand-in regression that responds to an interrupt with a normal result, an unrelated aborted result, and then idle. It asserts the two results' flags and the parent's reports, including the natural reply. Extended the existing spontaneous-abort test with the `read_session` assertion instead of creating another test with the same setup.

## Checks run

- `go test ./internal/server -run 'TestStopRacesNaturalCompletion|TestUnrequestedInterruptIsCauseUnknown' -timeout 45s -count=1` — passed.
- `make test-go` — passed, including formatting, lint, and the full Go race-detection suite.
- `git diff --check` and `git diff --cached --check` — passed.

## Verdict

No production-code findings. The pause is persisted independently of the running phase, and both machine-input gates are checked on the session's goroutine before delivery. Stop attribution is bounded by the first result or last callback; the added regression protects that distinction (F1). The client shares the archived overlay and retains the draft. Ready for the orchestrator's final check.
