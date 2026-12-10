# Steering receipts

## Plan

`.agents/plans/2026-12-10-003-steering-receipts.md`

## Summary

A parent can distinguish acceptance from uptake by message ID. A user can steer without Stop and see the correction move from the dimmed queue above the working row into the transcript. A refused or extension-handled Pi input no longer looks like a taken prompt or the end of a turn. Normal delivery timing and Stop behavior are unchanged.

## Checks run

- `make update-fixtures`, `make format-docs`, `make test-go` — updated the served MCP catalog; Go lint and race tests passed. The first lint pass flagged two expressions in the live test; both corrected.
- `make test-web` — lint, types and all 244 unit tests passed. Playwright: 170 passed, 18 skipped; the same case failed on both platforms because its old count excluded the new cancellation error. Changed the expected count from one to two (cancellation plus exit); `cd cmd/ox/web && npx playwright test --grep 'shows recorded senders and changes only successful sends'` passed both cases on their one rerun.
- `make -f Makefile -f .state/steering/after/live.mk steering` — runs `OX_LIVE=1 go test -race -count=1 -timeout=10m -overlay=.state/steering/after/overlay.json -run '^TestLiveSteering$' -v ./internal/server` with the Makefile key environment. The local overlay changes only the models/display name; the suite defaults are unchanged. All three harnesses passed in 42 seconds. Raw events: `.state/steering/after/live.log`; the baseline is unchanged.

| Harness/model | User steer taken | Parent receipt taken |
| --- | --- | --- |
| Claude Code `claude-sonnet-5-5` | `5LkhSHBzRz2` | `gZVQ8rxcbHj` |
| Pi `openai/gpt-6.1-terra` | `FSba9iPvuUR` | `dD27J48STQE` |
| Ur `deepseek/deepseek-v4.1-flash-1017` | `1654csoBLuH` | `7gje2w2Hbwd` |

Each correction waited behind a running foreground command. After release, the first successful tool result preceded the matching prompt, which preceded the next tool call and the turn result. Each parent receipt matched the waiting footer and later taken entry. On a third active command, user Stop left the child paused and the parent's send refused with no queued input.

## Manual verification

1. `make screenshots ONLY=steering`: compared the same scene before/after in both themes and widths. The waiting message now precedes the timer. Dark before/after pairs (before at left): `.state/steering/after/{desktop,phone}-dark-compare.jpg`. Full captures: `.state/steering/before/` and `.state/screenshots/steering/`.
2. Desktop Return and phone Send in `composer.spec.ts` (`--grep 'steers a running turn'`): one multiline `session/send`, no Stop/Resume/approval; one dimmed copy, then one ordinary entry on same-ID `prompt`. The editor accepted more text without refocusing. Captures: `.state/steering/after/{desktop,phone}-{waiting,taken}.png`.
3. Safari on the shared `Ox` Simulator: `python3 .state/steering/after/simulator.py` serves the working scene with an empty queue and records requests. Open its printed URL with `xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#Wq7vN2kLx4a"`. Use `axe tap --tap-style physical --udid "$UDID"` at (172,691) for Message, type `Check the caller`, tap Return (352,781), type `Keep testing`, and tap Send (355,358). The only client action was `session/send` with those exact two lines. Send `stand-in/notify` for `session/update` with `type: prompt`, the returned `message_id`, session ID and text. The row changed from dimmed to ordinary; `axe type 'Next note' --udid "$UDID"` went into the same focused editor with the software keyboard still open. `.state/steering/after/sim-{keyboard,waiting,taken}.png` and `sim.log` record it.
4. `make restart-dev` refreshed the checkout's existing development stack: `http://127.0.0.1:64915`.
