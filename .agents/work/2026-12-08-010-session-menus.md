# Session menus

## Plan

`.agents/plans/2026-12-08-010-session-menus.md`

## Summary

Task 4 is complete. Right-click and long press open the same session menu. Actions follow the live listing; Delete… requires confirmation and a refused action shows the daemon’s message. Rename… remains disabled for task 5.

## Departures from the plan

- The stand-in removes a destroyed session from `live` rather than tracking a second set of destroyed IDs. `reset()` rebuilds `live` from the scene.

## Checks run

- `make test-web` after moving the calls: 41 unit and 46 browser tests passed. Final: lint and types passed, 43 unit and 54 browser tests passed, 10 platform-specific cases skipped. No Playwright failures or retries.
- `make build-web`, `make format-docs`, `git diff --check`: passed.
- `make compare ONLY="parity-menu-session parity-menu-child"`: both menus captured in Chromium and WebKit, light and dark. The synthetic desktop click places the menu at the viewport origin rather than below the header as in the reference. Phone items use the shared 44-point row height and are taller than the reference. Rename… is dimmed as planned. Captures: `.state/compare/parity-menu-{session,child}/`.

## Manual verification

1. With the final test suite’s families fixture, serve the built web client:

   ```sh
   scene=$(find "$PWD/cmd/ox/web/test-results" -path '*failed-action*phone/scene.json' | head -1)
   scripts/screenshots.py serve "$scene"
   go build -o /tmp/ox-menu ./cmd/ox
   # Run /tmp/ox-menu with the printed relay arguments.
   ```

   In Chromium (1440×900) and WebKit (402×778), right-click Solo, choose Delete…, then Cancel. Open Gateway and Stitching; choose Archive on Resolvers. The desktop confirmation and both failure alerts were centered, while the phone confirmation sat at the bottom. Screenshots: `/tmp/ox-hoUB-manual/{desktop,phone}-{confirmation,alert}.png`.

2. In Safari on the booted iPhone 17, iOS 26.2, open the same relay and hold Solo, then tap Delete… (screen coordinates in points):

   ```sh
   xcrun simctl openurl "$UDID" "$URL"
   axe tap -x 50 -y 272 --hold 0.8 --tap-style physical --udid "$UDID"
   xcrun simctl io "$UDID" screenshot sim-menu.png
   xcrun simctl io "$UDID" recordVideo rise.mov & video=$!
   axe tap -x 95 -y 431 --tap-style physical --udid "$UDID"
   kill -INT "$video"
   ```

   The menu stayed open after lift. The sidebar remained visible; there was no native callout or text selection. Video frames show the confirmation rising from the bottom and coming to rest above Safari’s toolbar, with Delete above Cancel. Evidence: `/tmp/ox-hoUB-manual/{sim-menu.png,sim-confirm.png,rise.mov}`.
