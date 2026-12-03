# Show images Claude's tools return in the transcript

## Scope and coverage

Reviewed the uncommitted changes on `tool-result-images` against base
`2917cb41e4192209ec8262c779e11d180e3820d8` (HEAD, equal to `origin/main`'s
merge base), 21 files, checked against
`agents/plans/2026-11-28-tool-result-images.md`. The user approved the plan's
product questions as written, including the *Tool calls* requirement text.

Covered: the parser in `internal/claude/messages.go`, `agent.NewImage` and
`Image.UnmarshalJSON`, `storeImages` and its two callers on the session
goroutine, history recording and `read_session` rendering, the fake's
`read image` prompt, the web client's snapshot, `ToolCall`, and CSS, the three
documents, and the requirements diff (word for word against the plan). Open
`bug` issues #118, #108, and #33 do not touch this change.

Gaps:

- `/ox-work`'s Tests proved and Checks were not passed with the request, so
  this review ran the checks itself (below).

## Summary

| ID | Severity | Category   | Action   | Status | Title                                                  |
| -- | -------- | ---------- | -------- | ------ | ------------------------------------------------------ |
| F1 | Low      | Testing    | Rejected | —      | The base64-source guard has no test that fails without it |
| F2 | Low      | Testing    | Rejected | —      | Hiding an empty result `<pre>` has no test              |

## F1. The base64-source guard has no test that fails without it

Low · Testing · Rejected · `internal/claude/messages.go:142`

Removing `if c.Source.Type != "base64" { continue }` leaves
`TestTopLevelToolCallsArePublished` passing. A `url` source carries no `data`,
so it decodes to zero bytes, which `NewImage` already refuses.

### Evidence

Deleted the guard and ran `go test -race -run TestTopLevelToolCallsArePublished
./internal/claude`: `ok`. Restored.

### Action

Rejected: no realistic input tells the guard apart from `NewImage`'s refusal,
and the guard states the plan's decision to drop `url` sources at the place it
applies. Keeping it costs less than a contrived test.

## F2. Hiding an empty result `<pre>` has no test

Low · Testing · Rejected · `cmd/ox/web/src/SessionView.tsx:329`

The expanded card now omits the result's `<pre>` when its text is empty, so an
image-only result adds no empty box. No test covers it.

### Evidence

Read of the e2e suite: the new test checks the call stays collapsed and the
image loads, and does not expand the call.

### Action

Rejected: an empty `<pre>` has no role or text to locate, so a Playwright
check would need a CSS locator, which `cmd/ox/web/AGENTS.md` forbids. The
effect is purely visual.

## Checks run

- `make test` (lint, `go test -race ./...`, Node suites): passed.
- `make e2e`: 255 passed, 4 skipped.
- `OX_LIVE=1 go test -race -count=1 -run 'TestLive$/tool_result_image'
  ./internal/server` against Haiku: passed.
- Spot-checked removals, each restored:
  - `session.update` without `storeImages`: `TestToolResultImages` fails.
  - The parser accepting any decoded bytes in place of `NewImage`:
    `TestTopLevelToolCallsArePublished` fails.
  - `snapshot.ts` setting `tool.result = u.result` without `images`: the new
    e2e test fails.
  - The base64-source guard removed: no test fails (F1).

## Verdict

`Ready to commit`. F1 and F2 are rejected; no `Fix` or `Record` findings.
