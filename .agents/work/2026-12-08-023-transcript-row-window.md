# Open long transcripts at the newest rows

[Plan](../plans/2026-12-08-023-transcript-row-window.md)

The mounted view opens on the newest 32 finished rows, live tail and queue, and retains earlier batches of 16. A reversed flex column wraps one normal-order content block. Adding older rows requires no scroll writes, including during iOS momentum. The follow rule distinguishes reader offsets from write echoes; it compensates for changes below a visible passage, not for prepends. No native scroll anchoring or iOS 27 dependency.

## Simulator Safari, iOS 27.2

The production client was served through `ox` and the scene stand-in, with a read-only page probe. AXe swipes went toward older rows in a 96-station scene. On open, Station 85 was first in view, “Newest field report” last, offset zero. The first-visible sequence was **85 → 84 → 83 → … → 3 → 2 → 1**, every integer in order. Batches starting at 49, 33, 17 and 1 mounted while Stations 77, 61, 45 and 29 were in view. At each admission the retained station's screen movement matched only the ongoing swipe, with no jump of 16 rows.

Streaming 20 paragraphs while away kept Station 1 at the same point. Tapping return showed “Away 20.” Two further streamed updates ended on “Pinned 20.” and “Following 20.” respectively, each at offset zero with the return button absent. Evidence: `/tmp/ox-window-023/reverse/swipe.log`, `proxy.log` and `sim-*.png` in the same directory. The probe, scene and driver there reproduce the check.

## Checks

- `npm run build`, `npm run lint` (includes `tsc`) and `npx vitest run` passed: 128 unit tests.
- All 22 transcript and connection Playwright cases passed. Of the other specs, 61 passed and 10 were platform skips; one phone navigation test failed, then failed identically on its one rerun. Its setup used `scrollTo(0, 0)` to reach the oldest notes, which now means the newest end. Replaced it with native Home; the fixed case passed, including its Files/Back and hidden-stream assertions. Total: 84 passing cases and 10 platform skips.
- Desktop and phone screenshots from the stand-in expedition scene: `window-open.png` and `window-retained.png` for each project under `/tmp/ox-window-023/reverse/pw/`. `make compare ONLY=parity-scrolled` generated desktop comparisons but reported missing phone references for that scene. `make compare ONLY=parity-queued PLATFORM=phone` produced the phone comparisons. Output is under `.state/compare/`.
