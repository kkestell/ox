# OpenRouter settings

## Plan

`.agents/plans/2026-12-09-010-openrouter-settings.md`

## Summary

Both layouts open the same native Settings modal from the sidebar gear. OpenRouter presence is loaded on demand and refreshed on connection replacement. Save and Remove settle only the originating request, show errors inline, and leave pairing untouched. Only the mounted password input holds the draft. The plan's goal is met.

## Departures from the plan

- The user rejected the single-line field and heading's Done button. The revised layout stacks the label and full-width password field, with Save (or Remove) and Done in a separate footer. This eliminates the need to change the shared selectable Row.
- The user noticed phone header buttons lacked the desktop's bordered track. Moved the treatment from desktop layout CSS to a shared IconButton variant and applied it to both layouts' header buttons.

## Decisions

- Done initially takes focus, avoiding opening the phone keyboard before the user chooses the field. Replacing the reading on reconnect unmounts the entry, so an old draft is discarded rather than replayed.

## Checks run

- `make format-web && make format-docs` — passed.
- `make test-web` — lint and TypeScript passed; 222 Vitest cases and 152 Playwright cases passed, with 16 layout-specific skips. No retries or flakes.
- `git diff --check` — clean.

## Manual verification

Served the empty-key scene through the built relay, keeping real credentials out of the check. Captures and the headless capture helper are in `.state/openrouter/`.

```sh
make build-web
go build -o .state/openrouter/ox ./cmd/ox
scripts/screenshots.py serve parity-settings-openrouter-empty
# Run its printed relay command with .state/openrouter/ox instead of bin/ox.
# Write the relay's printed URL to .state/openrouter/url.
node .state/openrouter/visual.mjs
UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl ui "$UDID" appearance dark
xcrun simctl openurl "$UDID" "$(<.state/openrouter/url)"
axe tap -x 364 -y 746 --udid "$UDID" --tap-style physical
axe tap -x 200 -y 440 --udid "$UDID" --tap-style physical
xcrun simctl io "$UDID" screenshot .state/openrouter/ios-keyboard.png
```

Inspected `desktop.png`, `phone.png`, `ios-modal.png`, and `ios-keyboard.png`. The gear is opposite Add Workspace, and the revised modal gives the key its own full-width field and separate footer in all three browsers. On iOS, tapping the field opens the password keyboard without zooming or obscuring the modal. No reference parity comparisons ran.

After sharing header styling, repeated `make test-web` with the same passing counts. Used `node .state/openrouter/header.mjs` to capture both layouts and tapped the first session in iOS Safari (`axe tap -x 95 -y 185 --udid "$UDID" --tap-style physical`). Inspected `desktop-header.png`, `phone-detail.png`, `ios-header.png`, and `ios-detail.png`: the desktop buttons retain their appearance, and phone New Session, Back, and Files now match the bordered section track.
