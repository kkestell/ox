# Composer controls

## Plan

`.agents/plans/2026-12-09-003-composer-controls.md`

## Summary

Implemented session settings, command completion and subscription/context status. The shared composer exposes catalog-driven settings and command props to the draft editor; configure uses the existing operation gate until the RPC settles, independently of the daemon-held model/effort pair. Notification projections use the same snapshot boundary as the transcript. Approval and image integration hunks are preserved.

## Checks run

- `cd cmd/ox/web && npx vitest run src/settings.test.ts src/commands.test.ts src/usage.test.ts` — 6 passed in three files.
- `cd cmd/ox/web && npx vitest run src/store.test.ts src/calls.test.ts` — 21 passed in two files; `.state/controls/store-calls.log`.
- Controls-only `npx biome check --write` on the new modules, Menu, composer key hook and `tests/controls.spec.ts` — clean; `.state/controls/lint.log`.
- `cd cmd/ox/web && npx tsc --noEmit` — clean with the concurrent changes present at handoff; `.state/controls/typecheck-current.log`.

## Integrated validation

- `make test-web` — integrated run passed: 209 Vitest tests, 131 Playwright tests, 11 platform-specific skips; `.state/integration/test-web-3.log`. Reused this run rather than rerunning the suite.
- Inspected the successful interaction captures from `tests/controls.spec.ts` in Chromium at 1440×900 and WebKit at 402×778, copied from `cmd/ox/web/test-results` to `.state/integration/{desktop,phone}/`: `model-menu.png`, `long-model.png`, `pending.png`, `commands.png`, `usage.png`. The checked menu, held-change indicator, scrollable command list, usage and primary action remain visible; the long model truncates on phone. Reviewed both montages and desktop details in `.state/integration/`.
- Built the relay with `go build -o .state/integration/ox ./cmd/ox` and served `.state/integration/ios/scene.json` using `scripts/screenshots.py serve`, then launched the relay with its printed `-socket`, `-config`, and `-web-address 127.0.0.1:0` arguments. The scene combines the approval, question and usage histories on `_base.json`. Opened `#Oi6bJ5eRn9h` with `xcrun simctl openurl` on the booted 402×874 point iOS Simulator in dark mode. `axe tap --tap-style physical`, `axe type`, and `xcrun simctl io … screenshot` commands and outcomes are in `.state/integration/ios/actions.log`; see `settings-settled.png`, `usage-model-choices.png`, `settings-changed.png`, `usage.png`, `slash.png`, and `slash-completed.png` there. Chose Haiku, saw the changed label; saw all four usage pace colors and the wrapped context ring; typed `/` and tapped `/compact`, which completed without sending and kept the software keyboard visible. No confirmed layout or interaction defect.

Closing reference comparison for `parity-settings-menu parity-pending skills parity-skills parity-usage parity-usage-reset` is deferred to the milestone's grouped draft picker integration.
