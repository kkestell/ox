# Open local file links from transcripts

## Plan

`.agents/plans/2026-12-09-012-transcript-file-links.md`

## Summary

Markdown paths open in the viewing session’s file viewer when the file is inside its directory. Relative links use the author’s checkout; paths outside the viewer’s reach remain readable text. The file route is the actual href, so opening in a new tab works without leaving the transcript.

## Departures from the plan

- Archived sessions cannot browse files, so their local links also become text. An arriving listing refreshes already-frozen streaming blocks without waiting for more text. The store test covers both transitions.
- Only generated file anchors participate in delegated navigation. Ordinary fragment links keep native behavior even when the fragment resembles an Ox route.

## Checks run

- `make test-web` — lint and TypeScript clean; 237 unit tests and 169 Playwright tests passed, 17 layout-specific skips. No reruns.
- `make format-docs` — formatted the route documentation. No Go changes.

## Manual verification

- `make run-dev` (background), `make restart-dev` — live development stack at `http://127.0.0.1:59013`.
- `make screenshots ONLY='.state/scenes/transcript-file-links.json .state/scenes/transcript-linked-file.json'` — both scene overrides use the Playwright file-links scene (`cmd/ox/web/test-results/transcript-file-links-*-desktop/scene.json`), select `Aa1` on both platforms, and respectively wait for or click the `rate` link. Inspected light and dark on desktop Chromium and phone WebKit. The viewer showed `rate #1.ts` and its source. Dark-mode PR attachments:
  - `.state/screenshots/transcript-file-links/desktop-dark.png`
  - `.state/screenshots/transcript-file-links/phone-dark.png`
  - `.state/screenshots/transcript-linked-file/desktop-dark.png`
  - `.state/screenshots/transcript-linked-file/phone-dark.png`
- `scripts/screenshots.py serve .state/scenes/transcript-file-links.json` and its printed relay command — Command-clicked `rate` in Chromium: the original tab stayed on `#Aa1`, the new tab showed the file. In the shared `Ox` simulator, opened the same scene with `xcrun simctl openurl "$UDID" "$URL/#Aa1"`. `axe tap -x 255 -y 201 --udid "$UDID" --tap-style physical` opened `rate #1.ts`; tapping Back (`32,87`) restored the reply, not the file tree. Inspected `.state/inspection/simulator-file.png` and `.state/inspection/simulator-back.png`.
