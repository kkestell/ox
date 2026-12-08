# Add Workspace at the foot of the sidebar

## Plan

`.agents/plans/2026-12-08-012-add-workspace.md`

## Summary

Task 6 is complete. The Add Workspace prompt accepts only an absolute path, sends it as typed, switches to Workspaces on success, and shows the shared alert on failure. Its button stays at the foot of both sidebars, including during reconnection.

## Departures from the plan

- The stand-in assigns added workspaces distinct IDs rather than deriving them from the basename. Workspace lookup and removal use the ID, so folders with the same basename do not share an identity. An already registered path returns its existing ID without another notification.

## Checks run

- `make test-web`: the first invocation found one test formatting error; corrected. Lint and TypeScript passed, 44 unit tests passed, and Playwright passed 62 with 10 platform-specific skips and no retries.
- `make format-docs`: formatted the two changed documents.
- `make compare ONLY="iphone-sidebar parity-sidebar-marks parity-sidebar-active-empty"`: captured all requested desktop and phone scenes, light and dark. The button is visible in populated and empty sidebars. Captures: `.state/compare/{iphone-sidebar,parity-sidebar-marks,parity-sidebar-active-empty}/`.

## Manual verification

1. Serve the scene and run the relay:

   ```sh
   scripts/screenshots.py serve iphone-sidebar
   go build -o /tmp/ox-012-manual/ox ./cmd/ox
   /tmp/ox-012-manual/ox -socket <printed socket> -config <printed config> -web-address 127.0.0.1:47812
   ```

   In Chromium at 1440×900 and WebKit at 402×778, choose Active, open Add Workspace, type `/Users/Sam/Example-desktop` or `/Users/Sam/Example-phone`, and click Add. Stop the stand-in, open the prompt again, and submit another absolute path. The prompt is centered, Add starts disabled, the new heading appears under Workspaces, and the failure alert opens with OK while the reconnecting notice and footer coexist. Screenshots: `/tmp/ox-012-manual/{desktop,phone}-{prompt,typed,added,reconnecting,failed}.png`.

2. Open the same scene in Safari on the booted iPhone 17 (iOS 26.2):

   ```sh
   UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
   xcrun simctl ui "$UDID" appearance light
   xcrun simctl openurl "$UDID" http://127.0.0.1:47812/
   axe tap -x 38 -y 746 --udid "$UDID" --tap-style physical
   axe type '/Users/Sam/Developer/CaseSensitive' --udid "$UDID"
   axe tap -x 309 -y 450 --udid "$UDID" --tap-style physical
   ```

   Tapping the footer focuses the field and raises the keyboard. The prompt remains above the keyboard, with Cancel and Add fully visible at the original page scale. The keyboard initially has no writing suggestions, and typing preserves the mixed-case path. Add becomes enabled. AXe's hardware-key typing dismisses the software keyboard; tapping Add succeeds and the new heading `CaseSensitive` appears. Screenshots: `/tmp/ox-012-manual/sim-{sidebar,prompt,typed,added}.png`.
