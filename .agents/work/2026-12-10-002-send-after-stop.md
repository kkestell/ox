# Send a replacement instruction after Stop

## Plan

`.agents/plans/2026-12-10-002-send-after-stop.md`

## Summary

Stop leaves the editor and draft in place. Sending a replacement uses `session/send` alone. Resume without a prompt is in the sidebar menu; Unarchive remains the only composer overlay. No daemon, protocol, or harness implementation changed.

## Departures from the plan

- The requested live Pi model was corrected to GPT-6.1 Terra. Only the temporary test overlay changed model selections; the checked-in live suite keeps its defaults.

## Checks run

- `make test-web` — lint and types passed, 244 unit tests passed, 170 Playwright tests passed, 18 skipped. The Stop and Resume cases passed on both platforms.
- `make test-go` — lint and race tests passed in the normal noninteractive shell. An initial run under tmux gave the unrelated Ur `TestShellYOLO` a controlling terminal and timed out waiting for its `sudo true` tool result. No Ur test or production code changed.
- `make -f .state/paused-send/live/verify.mk verify-stop` — ran `OX_LIVE=1 go test -race -count=1 -timeout=10m -overlay=.state/paused-send/live/overlay.json -run '^TestLiveStopContract$' -v ./internal/server` with the Makefile environment. Pi `openai/gpt-6.1-terra`, Claude Code `claude-sonnet-5-5` and Ur `deepseek/deepseek-v4.1-flash-1017` passed. Each took the user's replacement first and its result preceded the held report.

## Manual verification

1. `make screenshots ONLY=paused` — compared light and dark at desktop and phone widths. Before: Resume covered the editor. After: the same session shows “Check the tests first.” with Send enabled. Full-size dark images are in `.state/paused-send/{before,after}/{desktop,phone}-dark.png` (not staged).
2. Safari in the `Ox` iOS Simulator, with the paused scene's selected child overridden to `state: running, accept_prompts: true`. Run `python3 .state/paused-send/simulator.py`, then `xcrun simctl openurl "$UDID" "http://127.0.0.1:<printed port>/#Sv3kD7mQa2x"`. Use `axe tap -x X -y Y --udid "$UDID" --tap-style physical`: tap Message (172,691), tap Stop (355,358), `axe type 'Check tests' --udid "$UDID"`, tap Return (352,781), `axe type 'Report back' --udid "$UDID"`, then tap Send (355,358). Without refocusing, both lines appeared in the editor above the open keyboard; after Send they appeared as queued input. The fixture recorded `session/interrupt` and `session/send` for `Sv3kD7mQa2x`, with exact send text `Check tests\nReport back`; no Resume or approval request. Captures: `.state/paused-send/sim-replacement-keyboard.png` and `sim-queued.png`.
3. `make run-dev` — development build available at `http://127.0.0.1:64915`.
