# Session input handoff: live setup fixes for Ur payload and Pi pending approval

## Scope and coverage

Follow-up to reviews 002–004 for the same staged change and plan (`.agents/plans/2026-12-10-006-session-input-handoff.md`). No brief is linked. Reviewed the final setup changes in `internal/server/live_shell_test.go` (`checkLiveShellCompletion` now runs a test-written `gate.sh`) and `internal/server/live_stop_test.go` (Pi's test extension replaces the marked prompt's assistant message with one `mcp__ox__shell` call), and the work log's "Reproduced live failures" section that records their causes and the final live run.

F1 is fixed.

**Both setups drive the intended real paths.**

- **Ur / managed shell.** The model still has to issue a real background `mcp__ox__shell` call, which Ox approves, owns across parking, and completes. Only the bytes the command writes and prints moved from the model's transcription to `gate.sh`. `sh gate.sh` runs in the session directory, the same directory the old relative `release` and `completed` paths assumed. The script's last `printf released` emits no newline, so `n.Output == "released"` and the `completed` file check keep their old meaning. A model that mistypes the command now fails visibly at the payload check (non-zero exit) instead of passing with altered bytes. This matches the recorded cause: the model put the prompt's trailing period into the `printf` argument and Ox delivered those bytes unchanged.
- **Pi / pending approval.** Pi 1.5.2 (the installed release) documents `message_end` as a chained transform whose handlers "can return `{ message }` to replace the finalized message" with the same role (`pi-coding-agent/docs/extensions.md:758`, `dist/core/extensions/runner.js:876-906`), and the agent loop takes tool calls from the finalized message (`pi-agent-core/dist/agent-loop.js:161-170`). The synthetic call therefore goes through Pi's tool execution and the Ox extension's `tool_call` approval dialog (`internal/pi/ox.js:92-110`), then MCP, Ox approval, the queued steer, and Stop, all unchanged. The hook fires once per marked prompt and leaves `error` and `aborted` results alone. The test now also requires the pending approval to be the shell call with command `true`, so a pass proves the fixture, not a model choice, reached the approval.

**Assertions are retained.** Every predicate from before is still present. The Pi setup check is stricter (approval type, tool name, and fixture command). The Ur payload and file-effect checks compare the same values and now print value-free booleans. No product code, adapter, or contract assertion changed.

**Work log.** It records each reproduced cause with diagnostic comparisons and states the final run: one `OX_LIVE=1 go test -json -race ...` pass of 12 cases (six managed-shell, three steering, three Stop-contract) across Pi, Claude Code, and Ur. That is one passing run covering 12 cases, not 12 separate passes. Earlier entries (lines 30 and 35) still call the Ur failure unexplained; the later section explains it. The log is chronological, so this is not a finding.

Gaps:

- No live tests were run here, at the orchestrator's instruction. The live results rest on the work log.
- Pi's handling of the replaced message was confirmed from the installed release's docs and source, not by running it.

## Summary

| ID | Severity | Category | Fix     | Title                                               |
| -- | -------- | -------- | ------- | --------------------------------------------------- |
| F1 | Low      | Comments | Trivial | `gate.sh` comment narrates the failure it replaced |

## F1. `gate.sh` comment narrates the failure it replaced

Low · Comments · Trivial (fixed) · `internal/server/live_shell_test.go:31`

The comment reads: "The fixture owns the bytes checked below, not the model transcribing a printf command (including the sentence's trailing punctuation)." The parenthetical and the contrast with the model describe the earlier failure, not the code. `AGENTS.md` ("Docs") says comments explain only non-obvious reasons and Git records history.

### Fix

Replaced the two lines with `// gate.sh holds the exact bytes the checks below expect.`

## Checks run

- `gofmt -l internal/server`: no output.
- `go vet ./internal/server`: passed.
- Read the installed Pi 1.5.2 extension docs, extension runner, and agent loop for `message_end` replacement semantics.

## Verdict

Both live setup fixes are sound: each removes one model-dependent step, keeps the real Ox and harness path under test, and keeps or tightens every assertion. The work log's causes and its single 12-case passing run support them. F1 is a one-line comment cleanup and does not block.
