# Active sidebar visibility

## Plan

`.agents/plans/2026-12-09-009-active-sidebar-visibility.md`

## Summary

Active keeps running and unread sessions and their ancestor paths visible even when their workspace and families are closed. Parked unread sessions qualify; reading or stopping them restores the ordinary filtering and visibility rules. The sidebar model owns the visible rows, drafts, and heading toggle availability. The plan's goal is met.

## Checks run

- `make lint-web` — passed.
- `cd cmd/ox/web && npx vitest run` — 220 passed.
- `cd cmd/ox/web && npx playwright test --output ../../../.state/active-sidebar/playwright` — 146 passed, 16 layout-specific skips, no retries or flakes.
- `make format-docs` — passed; `git diff --check` clean.

Logs are in `.state/active-sidebar/`.

## Manual verification

Used the synthetic scene and capture helpers in `.state/active-sidebar/` to drive a collapsed workspace with a parked unread root and a running grandchild.

```sh
make build-web
go build -o .state/active-sidebar/ox ./cmd/ox
rm -f .state/active-sidebar/done
python3 .state/active-sidebar/manual.py &
# Once the helper writes its URL:
node .state/active-sidebar/visual.mjs
UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl ui "$UDID" appearance dark
xcrun simctl openurl "$UDID" "$(<.state/active-sidebar/url)"
axe tap -x 50 -y 140 --udid "$UDID" --tap-style physical
axe tap -x 41 -y 88 --udid "$UDID" --tap-style physical
xcrun simctl io "$UDID" screenshot .state/active-sidebar/ios.png
touch .state/active-sidebar/done
```

Inspected `desktop.png`, `phone.png`, and `ios.png`. All three show the closed aurora heading, unread Review results, and the closed ancestor path Root → Port services → Bazel rules, with the usual trailing marks. The ordinary pinned and idle rows remain hidden. No reference parity comparisons ran.
