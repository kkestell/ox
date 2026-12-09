# Open long transcripts at the newest rows

## Goal

Deliver opening and scrolling for [long transcripts](../../docs/dev/web-ui/milestones/3-transcript.md#long-transcripts). The closing streaming profile is separate.

## Decisions

- Project the full snapshot as before. The mounted transcript, not the store, owns the rendered range. Start at the newest 32 finished rows; render the entire live tail and queue. Admit another 16 when the reader is within one viewport height of the oldest mounted row. Never evict admitted rows within the same mounted session. No spacers, estimated heights or history requests.
- A production Chromium probe on an M4 at 4× CPU slowdown measured 749 ms to first transcript paint with all 2,000 mixed rows mounted, versus 153 ms mounting 32. Both projected the whole snapshot. Times are medians of five cold opens per case after warm-up, not CI limits.
- Put one normal-flow content block in a `column-reverse` scroller. The block is at least the viewport height, so short content still starts at the top. The bottom is `scrollTop === 0`; scrolling upward makes it negative. Older rows and delayed images above the passage extend away from this origin: disable browser scroll anchoring and **never correct the offset for prepends**. Native momentum remains in control. This does not require iOS 27.

## Implementation

1. Retain the first ordinal in `useTranscriptFollow`. Start at `max(0, count - 32)`; only lower this ordinal on admission or a shorter replacement. Slice inside memoized `Finished` so a tail-only update doesn't re-render the suffix. Leave the projection, row keys, disclosure state and reading order unchanged.
2. On visible scroll, resize, reveal and commit, check the distance from the oldest mounted row: `scrollTop - (clientHeight - scrollHeight)`. Within one screen, request an absolute first ordinal 16 rows earlier, bounded at zero. Recheck after commit so a short batch cannot strand the reader.
3. `follow.ts` compares the measured offset against its previous visible offset clamped to the current range. A difference is reader motion even on the first sample after a client write: record the offset the browser actually accepted. Follow within 8 CSS pixels of zero; a resize alone preserves the existing flag.
4. To hold the passage when content changes **below** it, remember the leading visible row's ordinal and distance from its top to the content block's bottom. Find the row by binary search among normal-flow children. This distance survives a scroll or prepend unchanged. Account for changes in that distance and viewport height when away, including when settling a disclosure. While following, pin growth to zero. Keep one writer and the existing scroll and resize observers; no input listeners, animation timers or momentum detection.

## Verification

- Unit-test initial and retained suffixes, threshold, enlargement, hidden viewport and exhaustion. Test both sides of the 8px band, accepted writes versus reader moves, prepends through a swipe with no writes, independent tail growth, resize, reveal, shrink, return and disclosure.
- On desktop Chromium and phone WebKit, open a long history at its queued end. Use native PageUp, stream below the reader, and hold an expanded tool header under the same point while older rows and a delayed image mount. Check repeated Home reaches the oldest passage, return restores following, and same-session refresh retains the passage and open rows. Use native Home to reach the older notes before opening Files on the phone.
- Capture desktop and phone openings and retained passages. In iOS Simulator Safari, momentum-swipe through every batch in a numbered scene; record the observed sequence and stream while away and after returning to bottom. Update the [long-list architecture](../../docs/dev/architecture.md#long-lists) and the milestone's iOS decision.
