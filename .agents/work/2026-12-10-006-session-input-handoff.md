# Keep an earlier turn's shell completion across Stop

## Plan

`.agents/plans/2026-12-10-006-session-input-handoff.md`

## Summary

The session now owns the input it has not handed off and the notices it still owes. Fake and scripted harnesses confirm that an earlier command's untaken completion survives Stop, with one new attempt behind a resuming prompt or replacement. A completion from the stopped turn, an untaken drop notice, and an attempt cancelled by process exit stay discarded.

## Decisions

- `oweCompletion` builds the new input and registers its origin together. Callers cannot create a completion for delivery without identifying its launching turn.
- The scripted child selects Yolo through `session/configure` before it starts. No new harness hook or adapter change was needed.

## Checks run

- Before implementation: `go test -count=1 -timeout=25s -run 'TestShellTurnScope/at_harness' ./internal/server` failed waiting for the earlier completion's new `prompt_queued` after Resume. The original attempt had been cancelled.
- After implementation: `go test -count=1 -timeout=90s -run 'TestShellTurnScope|TestStopKeepsEarlierCompletion' -v ./internal/server` passed all eight cases. `go test -count=1 -timeout=45s -run '^TestStopDropsUntakenNotice$' -v ./internal/server` passed.
- `make format-docs && git diff --check` passed. The Stop, shell, and session guides required edits; the interface, teamwork, and harness guides still match. No interface or screenshot changed.
- `make test-go` initially stopped at the `thelper` lint in the live-test callback. After adding `t.Helper()`, the full target passed: zero lint findings, `go test -race ./...` green.
- With the Makefile environment, `OX_LIVE=1 go test -race -count=1 -failfast -run 'TestLiveManagedShell|TestLiveSteering|TestLiveStopContract' -v ./internal/server`: all six managed-shell scenarios and all three steering cases passed on Pi, Claude Code and Ur. `TestLiveStopContract/pi` failed after 24.28 s. The output filter retained `live_stop_test.go:109` (the shared helper), not its assertion. Fail-fast skipped the Claude Code and Ur Stop-contract cases.
- Diagnostic, same Makefile environment: `OX_LIVE=1 go test -race -count=1 -run '^TestLiveStopContract$' -v ./internal/server`. Claude Code and Ur passed. Pi failed during **Stop while Pi is waiting on approval with input queued**: `shell setup did not reach approval`, with a normal result (`IsError:false Interrupted:false StopRequested:false`). The test had not yet sent this Stop. No assertion, model, or credential was changed to bypass it.

## Review fix (F1)

- Changed only the Pi Stop-at-approval setup prompt in `internal/server/live_stop_test.go`: it explicitly ends the earlier no-tools instruction before asking Pi to run the shell command. No assertion, adapter, or product behavior changed.
- `make test-go` passed with zero lint findings and a passing race suite.
- With the Makefile environment, ran `OX_LIVE=1 go test -race -count=1 -run 'TestLiveManagedShell|TestLiveSteering|TestLiveStopContract' -v ./internal/server` once. Pi reached the approval and passed the full Stop contract, including the repeated Stop cycles and short-reply race. Claude Code and Ur also passed the Stop contract, and all three passed steering.
- The live command failed overall: `TestLiveManagedShell/earlier_completion/ur` failed after 6.05 s. The other five managed-shell cases passed. The sanitized output did not retain the failing assertion; its cause is unknown. Stopped without a retry.

## Review 003 fix (F1)

- Added fixed step labels to the six value-only failures identified in `checkLiveShellCompletion`. A filtered run can retain the failing step without retaining model, tool, or provider text. The predicates and test sequence are unchanged.
- The user accepts the one unexplained `earlier_completion/ur` failure and defers further investigation unless it recurs. The passing diagnostic in review 003 did not explain the failure, and the labels do not fix it.
- `gofmt -l internal/server/live_shell_test.go` produced no output; `git diff --check` passed. No live checks were run for this edit.

## Reproduced live failures

The next independent full run failed in Ur's earlier-completion payload assertion and Pi's Stop contract. The original output does not identify which payload field or which Pi stage failed. Both failures reproduced on the pre-fix prompts with diagnostic comparisons only; no provider, model, or tool text was retained.

- **Ur:** Five diagnostic cases passed; the sixth failed at the original payload assertion. Process ID and taken message ID matched, exit code was present and zero, and queued and taken output matched each other but not the expected output. Two exact equality checks were true: the command equalled the intended command plus the prompt's trailing period, and the output equalled the expected bytes plus a period. The model had included prose punctuation in the final `printf` argument. The handoff delivered those bytes unchanged.
- **Pi:** One diagnostic case passed; the next failed. The first shell approval and the external abort completed. At the Pi-only **Stop while Pi is waiting on approval with input queued** step, `approval=false normal_result=true exited=false`: Pi finished the setup turn instead of requesting a tool. Ox had not sent that Stop. There was no evidence of a provider error or incorrect interruption attribution.
- **Fixes:** For the managed-shell scenarios, the test writes `gate.sh`; only the test script spells the file effect and output bytes. For Pi's pending-approval step, the existing test extension selects one actual `mcp__ox__shell` call on the marked prompt through Pi's `message_end` hook. It leaves error and abort results alone. The test verifies the fixture command at the real approval before sending the steer. Pi, Ox and MCP still execute the normal approval, queue and interrupt paths. No adapter, production code, or contract assertion was removed or relaxed.
- **Checks:** `make test-go` passed (zero lint findings and `go test -race ./...`). Focused live `TestLiveManagedShell/earlier_completion/ur` and `TestLiveStopContract/pi` passed after changing their setups. The final `OX_LIVE=1 go test -json -race -count=1 -timeout=10m -run 'TestLiveManagedShell|TestLiveSteering|TestLiveStopContract' ./internal/server` passed once: six managed-shell, three steering and three Stop-contract cases across Pi, Claude Code and Ur. All live commands used the Makefile's environment and streamed `go test -json` to an allowlist before recording any output.
