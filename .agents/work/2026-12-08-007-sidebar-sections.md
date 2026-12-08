# Sidebar sections and workspace groups

## Plan

`.agents/plans/2026-12-08-007-sidebar-sections.md`

## Summary

Task 1 is complete. Both layouts render the same ordered top-level sessions, keep section and collapse choices across reconnects, and select sessions through the URL. Family rows, marks, menus and dialogs remain later tasks.

## Checks run

- `make test-web` — Biome and TypeScript clean; 36 Vitest and 36 Playwright cases passed, 10 skipped by platform guards. The final full run followed a change to extend radio hit targets to the full icon-button height. No failures or retries.
- `make build-web` and `make format-docs` — passed.

## Manual verification

1. `make compare ONLY="iphone-sidebar parity-sidebar-active-empty parity-sidebar-archived parity-sidebar-collapsed parity-archived"` — inspected all 18 light and dark comparisons under `.state/compare/`. The sections, ordered titles, headings and chevrons match the expected states. Empty text is centered in the available nav; the reference reserves space for a footer. The radio hit-target change left the inspected images unchanged.
2. Serve `scripts/screenshots.py serve parity-sidebar-archived` and run the printed relay command using a binary built with `go build -o .state/task1/ox ./cmd/ox`. In desktop Chromium, open the relay URL, choose Archived and click **Spike: WebGPU renderer**. Its row highlights and the detail shows the same title (`.state/task1/desktop-selected.png`).
3. In iPhone 17 Simulator Safari (iOS 26.2), open the same scene at the sidebar with `xcrun simctl openurl "$UDID" "$URL"`. Use `axe tap -x X -y Y --udid "$UDID" --tap-style physical` and capture with `xcrun simctl io "$UDID" screenshot <file>.png`. Tap `(290,141)` past **basalt** to collapse, `(41,88)` for Active (still collapsed), `(128,88)` for Archived (**delta** open), `(160,184)` for **Old onboarding experiment**, and `(37,88)` for Back. Back returns to Archived. On the final build `(129,68)` at the upper edge of Archived also switches sections. Screenshots: `.state/task1/safari-{workspaces,collapsed,active,archived,detail,back,edge}.png`.
