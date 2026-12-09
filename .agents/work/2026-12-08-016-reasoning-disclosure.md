# Reasoning rows and the shared disclosure

## Plan

`.agents/plans/2026-12-08-016-reasoning-disclosure.md`

## Summary

Reasoning is projected as a distinct growing or finished row, with the same
ordinals from compact history and live updates. The Markdown document is
rendered only while open. Open membership survives finalization and refresh,
and the toggle stays beside the start of the row when its body opens.

## Checks run

- `cd cmd/ox/web && npm run lint && npm run build` — passed.
- `cd cmd/ox/web && npx vitest run` — 72 passed.
- `cd cmd/ox/web && npx playwright test` — 74 passed, 10 existing skips;
  no failing tests or reruns on the implementation.
- `dprint fmt docs/dev/architecture.md` — formatted.
- Regression proof: ignoring recorded metadata boundaries in `project`
  failed the transcript unit test. Ignoring open membership in the finished
  list failed the reasoning and dropped-stream browser tests on both projects.
  Restored the implementation after these deliberate mutations; lint, build,
  and the unit suite passed again. Mutation traces and logs are under
  `/tmp/ox-reasoning/`.

## Manual verification

1. The reasoning interaction test captures the closed and keyboard-open states
   in Chromium at 1440×900 and WebKit at 402×778:

   ```sh
   cd cmd/ox/web
   npx playwright test -g 'reasoning opens independently'
   ```

   Read all four screenshots copied to
   `.state/reasoning-disclosure/{desktop,phone}-{closed,open}.png`. The short
   thought has no chevron, the expandable row has one, the full Markdown
   replaces the summary, and the focus ring is visible. The test also streams
   more reasoning, finalizes the open row, resizes the text column in both
   directions, and opens a long document without moving the leading toggle.

2. Native Safari in the iPhone Simulator (iOS 27.2). Build the web client and
   relay; serve a scene with session `Aa1` and this history:

   ```json
   [
     {"type":"reasoning","text":"A short thought."},
     {"type":"text","text":"A reply."},
     {"type":"reasoning","text":"[Continuing link]\n\n[Continuing link]: https://example.com/\n\nExpanded detail."},
     {"type":"done"}
   ]
   ```

   The scene used is `/tmp/ox-reasoning/scene.json`. To reproduce:

   ```sh
   make build-web
   go build -o /tmp/ox-reasoning/ox ./cmd/ox
   scripts/screenshots.py serve /tmp/ox-reasoning/scene.json
   # Run the printed relay command with /tmp/ox-reasoning/ox in place of bin/ox.
   UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
   xcrun simctl ui "$UDID" appearance light
   xcrun simctl openurl "$UDID" "$URL/#Aa1"
   xcrun simctl io "$UDID" screenshot .state/reasoning-disclosure/safari-closed.png
   /tmp/ox-foundation/axe/axe tap -x 28 -y 220 --udid "$UDID" --tap-style physical
   xcrun simctl io "$UDID" screenshot .state/reasoning-disclosure/safari-open.png
   /tmp/ox-foundation/axe/axe tap -x 374 -y 220 --udid "$UDID" --tap-style physical
   xcrun simctl io "$UDID" screenshot .state/reasoning-disclosure/safari-closed-again.png
   ```

   Read the three Safari screenshots. The trusted tap on the brain opened the
   full Markdown with a native link; the trusted tap on the chevron closed it.
   The row began at the same position in all three captures. Used the AXe
   binary from the transcript foundation task rather than waiting for a
   stalled Homebrew install.

## Follow-up work

- Full scene comparisons belong to the milestone closing check.
