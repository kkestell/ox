# Steering receipts

## Scope and coverage

Staged changes for `.agents/plans/2026-12-10-003-steering-receipts.md`: message IDs assigned at input construction, the `send_message` receipt answered on the recipient's goroutine, `read_session`'s taken header and waiting list, Pi's refused and handled prompts with `Tracker.Refuse`, reason-bearing drop notices, the queued group above the working row, and the matching tests and docs. The plan links no brief, and its Check your assumptions section is empty. I traced the Pi written-input index through `write`, `take`, `promptAnswered`, `Interrupt`, and `aborted`, and the drop path through `session.update` and `tellDropped`. I checked the daemon against the ownership rules in `docs/dev/architecture.md` and the client against `docs/dev/web-client.md`.

Gaps:

- I did not repeat the screenshot comparison or the iOS Simulator check. I relied on Work's captures.
- No test drives a refusal through the server to the parent's drop notice. The Pi unit test covers the reason up to `prompt_cancelled`, and the existing drop-notice tests cover the notice itself.

## Summary

| ID | Severity | Category      | Fix   | Title                                                        |
| -- | -------- | ------------- | ----- | ------------------------------------------------------------ |
| F1 | Low      | Testing       | Fixed | New steering Playwright test repeats the Stop test's setup   |
| F2 | Low      | Documentation | Fixed | Protocol table omits `prompt_cancelled`'s `error` field      |
| F3 | Low      | Comments      | Fixed | Stale `stateLine` comment and broken `tellDropped` wrap      |

## F1. New steering Playwright test repeats the Stop test's setup

Low · Testing · Fixed · `cmd/ox/web/tests/composer.spec.ts:96`

`steers a running turn without stopping it` opened session `b`, which is already running and accepting prompts, and sent from the composer. `stops a working turn without losing the unsent text` starts from the same page and state, and sends there before its first Stop. Two tests seeded and drove the same setup.

### Fix

Moved the steering assertions to the start of the Stop test, before its first Stop, and renamed it `steers and stops a working turn without losing the unsent text`. The steering part checks the exact `session/send`, one dimmed copy, a focused and empty editor, and uptake on same-ID `prompt`. It then types `draft` into the still-focused editor, where the Stop steps continue. The request log now also records `session/interrupt`. It asserts that only the send precedes uptake, and it checks the order of every send and interrupt at the end. Deleted the separate test.

## F2. Protocol table omits `prompt_cancelled`'s `error` field

Low · Documentation · Fixed · `docs/dev/protocol.md:873`

The session updates table mentioned `error` in the `prompt_cancelled` description but left it out of the fields column, where every other field is listed.

### Fix

Added `optional `error`: string` to the fields column and rephrased the description to say when it is present.

## F3. Stale `stateLine` comment and broken `tellDropped` wrap

Low · Comments · Fixed · `internal/server/transcript.go:139`, `internal/server/session.go:517`

The `stateLine` doc comment did not mention the new `reader` parameter or the waiting IDs. The edited `tellDropped` comment broke a sentence mid-line.

### Fix

The `stateLine` comment now says the line names the inputs that are messages from `reader`. The `tellDropped` comment is reflowed.

## Checks run

- `make test-go`: lint and race tests passed.
- `make test-web`: lint, types, and 244 unit tests passed. Playwright: 172 passed, 18 skipped.
- `OX_LIVE=1 go test -race -count=1 -timeout=10m -overlay=.state/steering/after/overlay.json -run '^TestLiveSteering$' -v ./internal/server` with the Makefile key environment. The overlay was regenerated from the staged live test, changing only Claude Code to `claude-sonnet-5-5` and Pi to `openai/gpt-6.1-terra`, with Ur on `deepseek/deepseek-v4.1-flash-1017`. Pi, Claude, and Ur passed in 48 seconds.
- After the fixes: `npx playwright test tests/composer.spec.ts` (16 passed, desktop and phone), `make lint-web`, `make format-docs`, `go build ./...`, and `go vet ./internal/server/`.

## Verdict

The change delivers the plan. Receipts carry the ID the child takes, `read_session` reports waiting and taken IDs to the right reader, Pi's refused or handled input no longer looks like uptake or a turn end, and the waiting correction sits above the timer. The live run confirms steering through a foreground call on all three harnesses. The three Low findings (F1–F3) are fixed.
