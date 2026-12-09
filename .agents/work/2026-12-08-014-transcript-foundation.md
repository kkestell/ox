# Transcript foundation

## Plan

`.agents/plans/2026-12-08-014-transcript-foundation.md`

## Summary

The selected conversation shows selectable Markdown, including the reply still arriving. Reconnect keeps the conversation visible until authoritative history replaces it. The text portion of milestone 3 is complete; row windowing, following, highlighting, and non-text rows remain outside this change.

## Checks run

- `make build-web lint-web` — passed (Vite, Biome, TypeScript).
- In `cmd/ox/web`, `npx vitest run` — 55 passed; `npx playwright test --workers=4` — 72 passed, 10 platform-specific skips, no retries.
- `dprint check docs/dev/architecture.md` — passed.

## Manual verification

1. Serve the small scene from `tests/transcript.spec.ts`, with the final fragment joined in its unfinished reply. The checked scene and screenshots are in `/tmp/ox-foundation/`.

   ```sh
   make build-web && go build -o /tmp/ox-foundation/ox ./cmd/ox
   scripts/screenshots.py serve /tmp/ox-foundation/scene.json
   # Run the printed relay command with /tmp/ox-foundation/ox in place of bin/ox.
   ```

   Open `/#Aa1` in Chromium (1440×900) and WebKit (402×778). The prompt shows emphasis and two lines in its trailing bubble. A single drag from the start of “First block” to the end of the following paragraph selected both. Captures: `desktop.png`, `phone.png`, `desktop-selection.png`, `phone-selection.png`.

2. In Safari on the iPhone 17 Simulator (iOS 27.2), open the same page. With the page at its initial position, press on the heading and drag beyond the paragraph in one gesture, then tap Copy:

   ```sh
   xcrun simctl openurl "$UDID" "$URL/#Aa1"
   axe drag --start-x 38 --start-y 219 --end-x 270 --end-y 342 --hold .75 --duration 1.2 --udid "$UDID"
   xcrun simctl io "$UDID" screenshot /tmp/ox-foundation/native-forward.png
   axe tap -x 65 -y 299 --udid "$UDID" --tap-style physical
   xcrun simctl pbpaste "$UDID"
   ```

   The native selection handles spanned both blocks. The pasteboard held `First block` then `Second block is still arriving.` on separate lines. Captures: `safari.png`, `native-forward.png`.
