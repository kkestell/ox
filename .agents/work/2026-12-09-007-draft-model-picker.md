# Group draft models by harness

## Plan

`.agents/plans/2026-12-09-006-draft-model-picker.md`

## Summary

The draft Model menu groups offered models by harness; a selection changes the harness, model and compatible effort in one store update. Existing sessions retain their flat model menus and configure only within their own harness. The plan's goal is met.

## Decisions

- Use a labelled ARIA menu group rather than a form fieldset; the heading's text is represented by the group's accessible name.
- Bound the shared menu's height before measuring it on each visual-viewport change, not just on open. This keeps the final choice reachable even when the viewport is small.

## Checks run

- `cd cmd/ox/web && npm run lint` — passed (Biome, TypeScript). The initial lint check required a narrowly scoped semantic-element suppression for the ARIA menu group.
- `cd cmd/ox/web && npx vitest run` — 210 passed.
- `cd cmd/ox/web && npx playwright test --output ../../../.state/draft-picker/playwright` — 131 passed, 11 platform-specific skips. No test reruns. Logs and captures under `.state/draft-picker/`.
- `git diff --check` — passed.

## Manual verification

- Inspected the `grouped-model-menu.png` and `ready-image-only.png` captures from `tests/drafts.spec.ts` at desktop (Chromium, 1440×900) and phone (WebKit, 402×778). Groups are labelled, the checked item is marked, and the selected label is restored after reload. The existing parked-session menu is still flat. No screenshot reference exists for the grouped menu.
- Ran the comparison script for `new-session parity-new-session` with its `OUT` set to `.state/draft-picker/compare`. Inspected `desktop-inspection.png` and `phone-inspection.png` in that directory: both schemes and supported platforms. The closed picker remains intact; the existing composer placeholder, disabled Send and absence of a harness icon still differ from the native references.
- Served an expanded catalog with 20 extra Pi models via `scripts/screenshots.py serve .state/draft-picker/ios/scene.json`, built `go build -o .state/draft-picker/ios/ox ./cmd/ox`, and ran the relay on its printed socket. At 1440×600 Chromium and 402×450 WebKit, opened New Session → Session Settings → Model, pressed End and saw the final option focused and visible. Enter selected DeepSeek V4.1 Flash / High. Captures `{desktop,phone}-long-menu{,-end}.png` and `scroll.log`.
- With that same fixture, opened Safari in the booted iOS Simulator using `xcrun simctl openurl`, dark appearance. Tapped New Session → Session Settings → Model with `axe tap --tap-style physical`. Swiped upward inside the full-height menu with `axe swipe --start-x 158 --start-y 740 --end-x 158 --end-y 130 --duration 0.65`; Ur appeared at the end. Tapped GLM 5.3 Flash and saw GLM 5.3 Flash / High in the closed picker. Exact simulator commands and captures are in `.state/draft-picker/ios/actions.log` and adjacent PNGs. Relay and fixture stopped after verification.
