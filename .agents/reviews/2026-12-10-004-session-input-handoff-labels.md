# Session input handoff: step labels for the live shell check

## Scope and coverage

Reviewed the fix for F1 of `.agents/reviews/2026-12-10-003-session-input-handoff-live-check.md`: the failure messages in `checkLiveShellCompletion`, `internal/server/live_shell_test.go:27-117`, and the shared helpers its failures can come from. Plan: `.agents/plans/2026-12-10-006-session-input-handoff.md`; no brief is linked. The fix is staged together with the rest of the change, so git cannot isolate it; I checked it against review 003's inventory of each assertion's line, predicate, and message.

Gaps:

- I ran no live test. The live suites are being run separately, and `make test-go` passed in the implementing session.

## Summary

No findings.

## Final status of review 003

**F1 is fixed.** The six value-only failures now open with a fixed label naming the step:

| Line | Label |
| ---- | ----- |
| 49 | `first turn harness exited:` |
| 52 | `first turn result error:` |
| 84 | `cancelled completion ID mismatch:` |
| 99 | `taken completion ID mismatch:` |
| 103 | `unexpected completion payload:` |
| 109 | `unexpected completion turn result:` |

Every assertion sits on the line review 003 listed, and each predicate matches the condition it recorded; only message text changed. Every failure in the function now carries a distinct label except line 78, whose OS error names the operation and path, as review 003 allowed. Failures inside shared helpers are labeled at their source: `c.call` prints the method, `sendUserPrompt` prints `send returned no message ID`, `listed` prints `is not listed`, `checkTakenCompletions` prints `taken completions`, and a wait that outlasts the deadline prints `no matching message before the test's deadline`. A filtered run can therefore keep the failing step without any model, tool, or provider text.

**The Ur failure remains unexplained.** The user accepted it pending a recurrence; the labels make a recurrence identifiable and do not explain the first one.

**Review 002's F1** stays fixed, as review 003 recorded.

## Checks run

- `go vet ./internal/server`: passed.

## Verdict

Review 003's F1 is fixed with no assertion changed, and every failure path in the live shell check now names its step. No code issue is open. The one unexplained `earlier_completion/ur` failure stands as the user accepted it.
