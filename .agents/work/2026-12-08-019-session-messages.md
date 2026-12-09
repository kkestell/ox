# Session messages

## Plan

`.agents/plans/2026-12-08-019-session-messages.md`

## Summary

Received messages and individual reports render from their recorded sender metadata. Successful Ox sends and child creations become message rows at the call's original ordinal; other outcomes remain tool rows. Both directions support Markdown and source-line disclosure.

## Departures from the plan

- Per the milestone's accepted decision, the daemon records `from_name` from a child sender's immutable name, omitting it for top-level senders. The client uses the recorded name or recorded label, not the ID. The existing scenes carry recorded labels and retain their appearance; the open-message scene now clicks the expandable heading by button role to distinguish it from the static report by the same sender. No stand-in change was needed.
- The replay test for changed send bodies is a separate focused case rather than part of the unfinished-call matrix. Existing server tests now assert child names on reports, drop notices and first messages; a wire-level test covers optional name serialization for queued inputs and the three lifecycle updates.

## Checks run

- `make test-go` — passes, including the Go linter and race suite. Initial full race run: `/tmp/ox-019-go.log`; final run including the wire test: `/tmp/ox-019-go-final.log`.
- From `cmd/ox/web`: `npm run lint`, `npm run build`, `npx vitest run` — pass (114 unit tests). Final unit log `/tmp/ox-019-vitest-final.log`.
- From `cmd/ox/web`: `npx playwright test --output=/tmp/ox-019-final-evidence` — 78 passed, 10 skipped; both projects passed the new case. Initial full browser suite also passed; final suite ran after aligning preview spacing and muting icons based on screenshot inspection. Log `/tmp/ox-019-playwright-final.log`.
- `dprint fmt docs/dev/protocol.md docs/dev/architecture.md`, `git diff --check` — pass.

## Manual verification

1. The message interaction in `tests/transcript.spec.ts` captures closed and open states on Chromium 1440×900 and WebKit 402×778. Inspected the screenshots at both widths under `/tmp/ox-019-final-evidence/transcript-messages-*`: muted icons and bodies, wrapped single source line without a button, and aligned expandable Markdown. The browser tests also drive completed, failed and stopped calls and recipient deletion while expanded. Reproduce with `npx playwright test tests/transcript.spec.ts -g 'shows recorded senders'` from the web directory.
2. Simulator Safari, booted iPhone (402pt wide), actual physical tap twice. Serve the built client with the existing open-message scene:

   ```sh
   go build -o /tmp/ox-019-sim/ox ./cmd/ox
   scripts/screenshots.py serve parity-message-open
   # Run the printed relay command with /tmp/ox-019-sim/ox in place of bin/ox.
   UDID=36972A9A-AC4A-4597-9A99-6B1AEB3E63A4
   AXE=/tmp/ox-foundation/axe/axe
   xcrun simctl ui "$UDID" appearance light
   xcrun simctl openurl "$UDID" 'http://127.0.0.1:55589/#Oi6bJ5eRn9h'
   "$AXE" tap -x 178 -y 320 --udid "$UDID" --tap-style physical
   "$AXE" tap -x 178 -y 320 --udid "$UDID" --tap-style physical
   ```

   Inspected `/tmp/ox-019-sim/{closed,open,recollapsed}.png`: the named heading stays fixed, the full body reveals both Markdown list items, and the second tap restores the original preview. The static report with the same heading remains static.

## Follow-up work

- Full scene comparisons at the milestone close, as planned.
