# Queued input, prompt images, and turn errors

## Plan

`.agents/plans/2026-12-08-020-queued-input-and-turn-errors.md`

## Summary

Untaken inputs project into a separate, faded queue. Input row keys survive uptake and refresh without changing the history ordinals of tools and streaming rows. Attachments render from the relay beneath prompt text, including image-only prompts. Failed turn results and exits with reasons append literal error rows after partial replies.

## Checks run

- From `cmd/ox/web`: `npm run lint`, `npm run build`, `npx vitest run` — pass (119 unit tests). Corrected the image-order test's union narrowing and annotated the two intentional accessibility lint exceptions before the final checks.
- From `cmd/ox/web`: `npx playwright test` — 78 passed, 10 platform skips; first run passed, including both projects' transcript interactions.
- `dprint fmt docs/dev/architecture.md`, `git diff --check` — pass.

## Manual verification

1. Chromium 1440×900 and WebKit 402×778: the transcript tests capture decoded prompt attachments, pending and taken inputs, failed turns and exits. Reproduce with `npx playwright test tests/transcript.spec.ts` from `cmd/ox/web`. Inspected screenshots copied to `/tmp/ox-020-evidence/`: prompt images below the bubble, queued thumbnails and message text faded together, narrow attachments wrapping in source order, and turn errors red with the warning icon independently of failed tools. The taken message disclosure stays open and the images return to full opacity. The desktop exit capture shows both lines of literal text; the phone exit was below the captured scroll position, with the interrupted error visible in the phone tools capture. Browser assertions cover both reasons on both widths.
2. Native Safari on the booted iPhone Simulator (402pt, iOS 27.2). The compact temporary scene `/tmp/ox-020-sim/scene.json` is derived from the messages test fixture, with a partial reply, interrupted result and queued report added. Served the built client and tapped the report chevron:

   ```sh
   go build -o /tmp/ox-020-sim/ox ./cmd/ox
   scripts/screenshots.py serve /tmp/ox-020-sim/scene.json
   # Run the printed relay command with /tmp/ox-020-sim/ox instead of bin/ox.
   UDID=36972A9A-AC4A-4597-9A99-6B1AEB3E63A4
   xcrun simctl ui "$UDID" appearance dark
   xcrun simctl openurl "$UDID" 'http://127.0.0.1:58115/#Aa1'
   xcrun simctl io "$UDID" screenshot /tmp/ox-020-sim/queued-closed.png
   /tmp/ox-foundation/axe/axe tap -x 164 -y 682 --udid "$UDID" --tap-style physical
   xcrun simctl io "$UDID" screenshot /tmp/ox-020-sim/queued-open.png
   ```

   Inspected both captures. The three queued images wrap onto two lines, retain their aspect ratios, and remain dimmed along with the incoming messages. The partial reply precedes the warning. The report expands in place on the physical tap.

## Follow-up work

- Full scene comparisons at milestone close, as planned.
