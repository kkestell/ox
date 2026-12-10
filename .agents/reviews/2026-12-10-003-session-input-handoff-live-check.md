# Session input handoff: F1 fix and the failed Ur live check

## Scope and coverage

Follow-up to `.agents/reviews/2026-12-10-002-session-input-handoff.md`, for the same staged change and plan (`.agents/plans/2026-12-10-006-session-input-handoff.md`). No brief is linked. Reviewed two things: the fix for that review's F1 in `internal/server/live_stop_test.go`, and the one failure in the fix's live run, `TestLiveManagedShell/earlier_completion/ur`, which failed after 6.05 s with its assertion lost.

This review records findings only. Fixes are assigned to the implementing session, so F1 below is unfixed and carries the label of the fix it needs.

**Review 002's F1 is fixed.** The staged diff changes one line of `live_stop_test.go`: the Pi-only setup prompt at line 558 now opens by ending the no-tools instruction. No assertion changed. The child is sent nothing after that step (lines 559–592 only wait on events, and the later steps drive the parent), so lifting the instruction affects no later step. The fix session's recorded run shows `TestLiveStopContract/pi` passing in 34.44 s with its three Pi milestones logged, and the Claude Code and Ur Stop contracts and all three steering cases passing.

**The Ur failure is unresolved.** Its cause cannot be recovered: the failing run's output was discarded, and the one diagnostic run allowed here passed. Source tracing and that run found no product regression and no ordering in the test that fails fast. The live check stands at one unexplained failure in three Ur runs of this scenario: the work log's first run passed, the fix run failed, the diagnostic passed. The pass is not a verification and does not clear the failure.

What the evidence does establish:

- **An assertion fired; no event went missing.** Every wait in the live client lasts until the test binary's deadline (`internal/server/client_test.go:133-144`), and the failing command set no `-timeout`. A failure at 6.05 s is therefore a `t.Fatal` or a refused RPC, never an event that did not arrive.
- **Where it fell, by timing, as an inference.** In the failing run `parked/ur` passed in 5.99 s. The stop variant needs one more model request to reach its approval and another for the completion's turn. In the diagnostic, the session parked at 4.60 s, the second prompt's approval arrived at 5.82 s, Stop and Resume finished by 6.07 s, and the final result came at 6.85 s. A failure 0.06 s past the whole of `parked/ur` falls roughly 0.8–1.2 s after the park, which is when the second prompt's first model response lands (`live_shell_test.go:71-75`) or just after it (lines 82–99). It is too early for the final result at line 108. Model latency varies enough that the timing cannot separate line 74 from lines 84–99, or fully exclude line 64.
- **The product sequence on Ur matches the plan.** The diagnostic's event sequence is under F1's Evidence.
- **One ordering hazard exists and is ruled out as the cause.** Stop cancels the Ox shell approval, which answers Ur's pending tool call, before it writes the interrupt (`internal/server/session.go:190-202`; the order predates this change). If Ur's loop handled the answer first, it would take the queued completion into the turn being stopped (`internal/ur/engine/turn.go:185-192`, `113-123`), and the test would wait at line 83 for a cancellation that never comes. That is a wait until the deadline, not a failure at 6 s. In the diagnostic the interrupt was handled first: no tool result was published for the cancelled call. It is not a finding here: it was not observed, and it is not from this change.

Not established: that the model declined the second shell call. The first prompt says `Use Ox's shell tool exactly once`, and the second asks for the shell tool again, which a model may take as a standing limit, as Pi took the no-tools instruction in review 002's F1. The timing fits a failure at line 74. Against it, DeepSeek made the call in the diagnostic and must have in the work log's first run, which passed. Nothing confirms it, so it is not a finding.

Gaps:

- I ran one live test once: the earlier-completion scenario on Ur, through a temporary wrapper that called the staged `checkLiveShellCompletion` unchanged and recorded sanitized structure. I did not run `TestLiveManagedShell` under its own name, any other live test, or `make test-go`. That the Pi Stop contract passes rests on the fix session's recorded output.
- The diagnostic kept no model text, tool output, command text, or error text. It kept update types, states, flags, exit codes, lengths, and ordinals for message, request, and process IDs.
- No assertion fired in the diagnostic, so it captured no failing location. The assertion locations are the static inventory in F1.

## Summary

| ID | Severity | Category | Fix     | Title                                                               |
| -- | -------- | -------- | ------- | ------------------------------------------------------------------- |
| F1 | Medium   | Testing  | Trivial | A failed earlier-completion check cannot be identified from its output |

## F1. A failed earlier-completion check cannot be identified from its output

Medium · Testing · Trivial (not fixed here) · `internal/server/live_shell_test.go:27`

When any step of `checkLiveShellCompletion` fails, the output does not say which. Go reports every failure in it at `live_stop_test.go:109`, and seven of its assertions print only a value. Live output has to be stripped of model, tool, and provider text before it is kept, and for six of the seven nothing is left once it is; line 78's OS error describes itself. This is why one failure of the plan's live check cost an investigation and is still unexplained, and the next one will be the same.

The location is lost because `checkLiveShellCompletion` (line 28), the callback that calls it (line 19), and `withLiveFamily` are all marked `t.Helper()`, which the `thelper` lint requires. Go attributes a failure to the first caller that is not a helper: the `t.Run` callback in `withLiveFamily`, whose call is `live_stop_test.go:109`. The helpers it calls report there too.

| Line | Fails when | Prints |
| ---- | ---------- | ------ |
| 43 | the first turn asks approval for a tool other than the shell | `unexpected approval` and the request |
| 49 | the harness exits in the first turn | the exit error only |
| 52 | the first turn ends in an error | the result text only |
| 64 | the parked session does not have one background process named in a tool result | `parked processes:` and the tool results |
| 74 | the second prompt's first event is not a shell approval | `expected shell approval, got` and the update |
| 78 | the release file cannot be written | the OS error only |
| 84 | the cancelled attempt has another message ID | the update only |
| 87 | Stop did not pause, or left input queued | `Stop did not pause with an empty queue` |
| 93 | the new attempt reuses the cancelled ID | `reused cancelled attempt:` and the update |
| 99 | the taken completion has another message ID | the update only |
| 103 | the completion's process, exit code, or output is wrong | the completion only |
| 106 | the command's file is missing or wrong | `command effect` and the content |
| 109 | the completion's turn errors or is not quiet | the result only |
| 114 | a second completion attempt was queued | `extra completion attempt:` and the update |
| `shell_test.go:261` | history's taken completions or the queue are wrong | `taken completions` and IDs |

Lines 43, 52, 64, and 74 fail on what the model did, and 49, 52, and 109 can fail on the provider. The others fail only on what Ox did.

### Evidence

The fix session's recorded output shows every logged line of `TestLiveStopContract` attributed to `live_stop_test.go:109`. Its output filter kept only four Stop-contract phrases, so the failing line of `earlier_completion/ur` was dropped whatever it said.

The diagnostic run recorded the call stack on return and confirmed the chain: `checkLiveShellCompletion` is called from the callback, which is called from `withLiveFamily` at `live_stop_test.go:109`.

The same run passed in 16.63 s (6.9 s in the check; Ur's race build was cold) and showed this sequence on Ur, which is the behavior the plan requires:

| Time | Event |
| ---- | ----- |
| 2.78 s | first turn calls the shell with the exact command, `background=true`; approved; one background process |
| 3.55 s, 4.60 s | first turn's result, not an error; session parks |
| 5.82 s | second turn calls the shell with exactly `touch second`; Ox asks for approval |
| 5.98 s | first process exits 0; its completion is queued as message 3 |
| 5.983 s | Stop: session paused, approval cancelled |
| 5.991 s | completion, message 3, cancelled |
| 5.992 s | second turn's result: interrupted, `stop_requested`, not quiet |
| 6.07 s | Resume: completion queued again as message 4, taken 5 ms later |
| 6.85 s | message 4's result: not an error, quiet |

At the end the session was idle and not paused, with nothing queued and no approval pending. History held three prompts, one of them a completion, for message 4. `release` and `completed` existed and `second` did not, so the stopped call never ran.

### Fix

Needed, in `internal/server/live_shell_test.go` only, with no assertion changed: give the failures at lines 49, 52, 84, 99, 103, and 109 a fixed leading label that names the step, as lines 43, 64, 74, 87, 93, 106, and 114 have. A run whose output is filtered can then keep each failure's label and report the step, without a location and without any external text.

The labels do not explain the failure already seen. That needs another occurrence with its label kept, which means running the plan's live command again. Whether to run it again, and what a pass after an unexplained failure is worth, is the user's call.

## Checks run

- `OX_LIVE=1 go test -race -count=1 -timeout 240s -run '^TestDiagEarlierCompletion$/^ur$' -v ./internal/server`, once, with the Makefile's environment: passed in 16.63 s. `TestDiagEarlierCompletion` was a temporary untracked test that ran `checkLiveShellCompletion(t, c, true)` under `withLiveFamily`, as the staged test does, with a client that also recorded sanitized updates. Its output went through a filter that printed only that record, test names, and results. The file is deleted.
- `go vet ./internal/server` with the temporary file present: passed.

## Verdict

Review 002's F1 is fixed and verified by the fix session's run: Pi reaches the approval and passes the full Stop contract, with no assertion changed.

The change is still not fully verified. `TestLiveManagedShell/earlier_completion/ur` failed once in the plan's live command and its cause is unknown. I found no product regression in source or in one passing diagnostic run, whose event sequence on Ur matches the plan, and no test race that would fail in 6 s. The failure is unresolved, not cleared. F1 makes the next failure identifiable; it does not explain this one. The blocker is evidence that no longer exists, and closing it takes another run of the live command, which is the user's decision.
