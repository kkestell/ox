# Tell reader scrolls from client writes by offset

## Goal

Implement [Following](../../docs/dev/web-ui/milestones/3-transcript.md#following) from the transcript's measured position. One unexplained upward move outside the bottom band stops following; the client need not witness how the reader moved there.

## Related code

- `cmd/ox/web/src/follow.ts` decides whether to pin the transcript or show **Scroll to Bottom**. `useTranscriptFollow.ts` samples the scroller and its content, writes `scrollTop`, and reports disclosure commits.
- `Transcript.tsx` already mounts the hook once for the loaded view, supplies the disclosure set and wires the button. `Transcript.module.css` already disables scroll anchoring. The phone layout hides this view under Files; a same-session refresh keeps it mounted. No changes to those owners.

## Decisions

- Keep one following flag and one previous visible `Sample` (viewport width and height, content height, top). Its top is the last **observed or client-written** offset. An instant client write replaces that top with the offset the browser actually accepted, synchronously. It is a baseline, not a flag to ignore the next event: an echo may never arrive, and the first callback after a write may already see the reader elsewhere.
- Use the same ordinary measurement for native `scroll` and the `ResizeObserver` on the two boxes. In either callback, clamp the measured top to `[0, bottom]`, where `bottom = max(0, content − height)`. Compare it with the previous top clamped to **today's** range. This removes exactly the movement that a smaller scroll range explains. An ordinary sample is decided in this order:

  | Measured change | Decision |
  | --- | --- |
  | Top differs from the expected clamped top | The reader moved, even if geometry also changed. Follow iff the new gap is at most 8 CSS px; do not write on this sample. This handles a single move away, intermediate native scroll steps and a scroll back into range without waiting for `scrollend`. |
  | Viewport width or height changed, including rewrap | Preserve the flag. Pin if following; stay away otherwise, even when the resize exposed the end. |
  | Content height changed, viewport unchanged | Pin if following. If away, resume only when the new end is within 8 px. A content shrink that clamps to the end can therefore resume; its later scroll echo does nothing. |
  | Nothing changed | No write or change of flag. |

- Keep the existing exceptions explicit: first visible measurement and local button click follow and pin; a committed disclosure settles from the gap **without writing**; a zero-height Files measurement is ignored and reveal preserves the flag, pinning only if following. Pinning targets the exact bottom but never writes if already there or if the content fits. The button is the inverse of the flag, not a fresh gap calculation. Remote session activity triggers no jump.

## Check your assumptions

None.

## Test plan

- In `cmd/ox/web/src/follow.test.ts`, adapt `view()` to record applied writes just as the hook does. In the opening/growth/echo test, exercise a delayed or missing echo: after a write, an unchanged measurement is inert, but a changed offset before any echo is still a move. Record a non-bottom client write and show that measuring the written top preserves the flag, while an unwritten move from there changes it. No row-window fixture needed.
- Replace the two-distinct-unwitnessed-moves test with the single-move rule: starting pinned, one upward move outside tolerance, short of the top, shows the button immediately; repeated samples and streamed growth do not pin it; jump follows the next growth. Retain clamped overscroll coverage. Adapt the existing 8/9 px cases to ordinary samples: yield without a write when upward movement and growth arrive together (including when still within the band); make further upward steps coincide with growth and verify the view stays away outside the band. The last measured gap of 8 follows the next growth, 9 does not; a downward move into range resumes. No synthetic reader-intent or end event.
- Retain the width-rewrap and height-clamp cases, including duplicate callbacks after clamping while away. Contrast with the existing content-change/disclosure case: a shrink into range resumes, a disclosure in range does not immediately write, and one out of range holds the view still as more text arrives. Keep the fitting-content and subsequent small-growth assertions.
- In `cmd/ox/web/tests/transcript.spec.ts`, change only the two-move portion of “opens at the last passage and follows only while the reader stays there”: move the named transcript up once with `scrollBy`, short of the top, without injecting input; expect the button **in the viewport on that first move**. Keep that position close enough to the end for the existing resize to expose it, and retain the resize, button, remote-output and real wheel/Home/End assertions. No event-count helper, waits for `scrollend`, sleeps, or offset assertions. Keep the desktop/phone following and away screenshots.
- Leave existing disclosure, short-session, reconnect and phone Files tests in `tests/{transcript,navigation,connection}.spec.ts` intact. On iOS Safari check a swipe and keyboard appearance/dismissal both while following and while away: the end stays visible when following, and the old passage and button remain accessible when away. No status-bar gesture case.

## Implementation plan

1. Simplify `cmd/ox/web/src/follow.ts` to the decisions above. Drop the four-way mode and the reader, scroll and end causes; keep ordinary measurement, disclosure, reveal and jump. Have `transcriptFollow()` expose the measurement decision and `recordWrite(top)` on the same instance. Measurement saves the sample it actually read; `recordWrite` updates its top without deciding whether to follow. Do not keep another historical write alongside the baseline.
2. In `cmd/ox/web/src/useTranscriptFollow.ts`, put the assignment and immediate `recordWrite(el.scrollTop)` together in one local `writeTop` path and use it for every requested pin. This is also the path for a client offset correction, without adding a second writer or exposing an unused hook API. Remove input listeners, key lists, pointer/touch tracking, animation frames and `scrollend`. Keep one viewport `scroll` listener, one observer on the existing two elements, the layout-effect disclosure measurement, hidden/reveal handling and unmount cleanup. No scroll animation or React update per scroll step: publish only button visibility changes.
3. Update the two test files as above. No changes to rendering, navigation, layout, protocol, or the staged milestone.

## Documentation updates

In [Web client → Transcript](../../docs/dev/architecture.md#transcript), describe the visible scroller's one offset baseline, the single path for client writes, and why comparing after clamping distinguishes reader moves from layout changes regardless of callback order. Keep the disclosure, Files, keyboard and Long lists facts intact.
