# Session composer

## Plan

`.agents/plans/2026-12-09-002-session-composer.md`

## Summary

Implemented the selected-session composer with native growing textarea, per-session saved drafts, RPC-owned send/interrupt, local jump to bottom, inline refusal restoration, shared Stop menu and archived overlay. The goal is met; a transcript-window test is flaky and needs review before sign-off.

## Departures from the plan

- The existing long-history test's 43-paragraph station no longer put the tool header inside the second viewport when the composer reduced the transcript's height. Shortened that station to 38 paragraphs, preserving its window-admission assertions on both layouts. A different step of that test (the final Home scroll) later failed intermittently; see Checks run.
- The desktop action retains its accent while hovered, and a mouse click on either primary action preserves an already focused editor.

## Checks run

- `make test-web` — lint, TypeScript, 162 Vitest tests passed. Initial Playwright run: 94 passed, one phone long-history test failed at its header viewport assertion, 11 skipped. Its single rerun failed at the same assertion. Trace: `/tmp/ox-composer-long-history-first.zip`. Adjusted the fixture; the focused test then passed on desktop and phone. A full run with expanded composer coverage passed: 97 passed, 11 skipped.
- Final `make test-web` after preserving editor focus: all unit tests and all composer cases passed, 96 Playwright passed, 11 skipped, one failure in the phone long-history test at the final `Station 1` visibility assertion. Its single rerun passed. Flaky test; stopped further test execution. Original failing trace: `/tmp/ox-composer-long-history-home-failure.zip`; log: `/tmp/ox-composer-task-final-web-focus.log`.
- `make format-docs` — passed; `git diff --check` — passed.

## Manual verification

1. `make compare ONLY='parity-composer-typed parity-composer-error'` generated desktop and phone light/dark comparisons in `.state/compare/`. Inspected paired captures: typed text and error warning above the editor match the hierarchy; later milestone controls and usage are intentionally absent. Existing transcript-width and reasoning-reference differences remain outside this task. Composite captures: `/tmp/ox-parity-composer-typed.png`, `/tmp/ox-parity-composer-error.png`.
2. Playwright composer captures for blank/disabled, multiline, capped, running Stop and archived overlay were inspected on both platforms. The eight-line editor is scrollable with the action reachable. Montages: `/tmp/ox-composer-states-desktop.png`, `/tmp/ox-composer-states-phone.png`.
3. Real Safari on booted iOS 27.2 Simulator, 402×874 pt. Built the relay with `go build -buildvcs=false -o /tmp/ox-composer-relay ./cmd/ox`; ran `scripts/screenshots.py serve parity-composer-typed`, the printed relay command with that binary, and `xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#Wq7vN2kLx4a"`. Used physical `axe tap`, `axe key 40`, `axe type --layout us`, `axe touch --down --up --delay 0.8`, and `axe swipe`. Focused the textarea, entered eleven lines, verified the capped internal scroll and reachability of Send above the software keyboard with no zoom; long-pressed Send to open Stop, selected Stop, saw the unchanged draft and restored keyboard, dismissed with the keyboard's Done, swiped away and refocused. Pinned and away states survived the keyboard resize; the return button stayed above the composer. Captures `/tmp/ox-composer-ios-{initial,keyboard,capped,menu,stopped,away,away-keyboard}.png`.
4. AXe was absent from PATH. Homebrew installation failed because the separate Command Line Tools package is 26.6 although xcode-select points at Xcode 27.2; CLT update requires administrator password. Located the previous working AXe 2.2.0 distribution in the main checkout. At user's request copied the complete distribution (including frameworks and bundle) to `~/.local/opt/axe` and installed its launcher at `~/.local/bin/axe`; `axe --version` and `axe displays --udid 36972A9A-AC4A-4597-9A99-6B1AEB3E63A4` passed. No checkout dependency remains for the PATH installation.

## Follow-up work

- Fix the flaky long-history phone test's final Home scroll before sign-off; inspect the retained trace rather than retrying until green.
