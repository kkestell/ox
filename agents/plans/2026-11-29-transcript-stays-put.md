# Keep the transcript still while scrolled up

## Goal

While a reply streams and the user has scrolled up, the content they are reading drifts (~80px per 250ms in a browser whose scroll anchoring does not hold it). The transcript must not move unless the user scrolls. Scrolling back to the bottom, Jump to bottom, sending, and answering an approval or question resume following and lock the view to the bottom.

Cause: `.log` is `flex-direction: column-reverse` with scroll offset 0 as the bottom, so content added at the bottom shifts everything above it; only the browser's scroll anchoring compensates. The fix removes the dependence on anchoring.

## Related code

- `cmd/ox/web/src/style.css` (~549) — `.log` column-reverse, stale comment about anchoring.
- `cmd/ox/web/src/SessionView.tsx` — `atBottom` signal (`scrollTop > -1`), `toBottom` (`scrollTop = 0`), `keepRowInPlace`, `onSettled` restore of `control.scroll()`; `toBottom` is already called on send and on answering an approval or question (line ~166).
- `cmd/ox/web/src/sessionControl.ts` (123, 326) — `scroll` offset kept so a rebuilt view (group split/close) restores it.
- `cmd/ox/web/e2e/session.spec.ts` (~700–830, 440–470) — scrolled-up specs; `workspace.spec.ts:1148` — keeps scroll position across split, asserts negative `scrollTop`.
- `cmd/ox/web/src/Sidebar.tsx:254` — existing `ResizeObserver` pattern.

## Decisions

- **Layout:** top-down flow. Drop `column-reverse` on `.log`; `.transcript` keeps `min-height: 100%`. Scroll offset 0 is the top; the bottom is `scrollHeight - clientHeight`. Growth below the viewport cannot move what is above it, in any browser. Replace the CSS comment with one that says that.
- **Construction (one source for "following"):** the existing `atBottom` signal in `SessionView` is the only fact. It is set from geometry by one function `measure()` (`scrollHeight - scrollTop - clientHeight < 1`), called from `onScroll` and after `keepRowInPlace` toggles a row. The Jump to bottom button shows on `!atBottom()`; the ResizeObserver reads the same signal. No second flag.
- **Following:** a `ResizeObserver` created in `onSettled`, observing both `log` (scroller size: composer or window resize) and `.transcript` (content growth), disconnected in cleanup. Its callback pins (`log.scrollTop = log.scrollHeight`) only when `atBottom()` is true. Content growth fires no scroll event, so the signal stays true until the observer pins; a user scroll up fires a scroll event that sets it false, so later growth leaves the view alone. Pinning fires a scroll event that measures at-bottom, keeping the signal true.
- **toBottom:** sets `atBottom` true and pins. Send and approval/question answers already call it, so content that arrives afterwards is followed.
- **keepRowInPlace:** with top-down flow, opening a row unfolds below its summary, so the summary stays put without compensation. Remove the `scrollTop +=` compensation and the comment about bottom anchoring; keep the preventDefault toggle, then call `measure()` so a row opened at the bottom leaves the bottom (not followed; the observer must not snap down past the summary) and a row closed back at the bottom resumes following. The Reasoning `mount` comment (opened text is mounted before the toggle) is reworded to match, or `mount` is kept only if the summary still needs the content mounted before the toggle for the e2e assertion; the implementer removes it if the spec passes without it.
- **Saved scroll:** `sessionControl`'s `scroll: number` becomes `scroll: number | "bottom"`, default `"bottom"`. `onScroll` stores `"bottom"` when at the bottom, else `scrollTop`. A rebuilt view restores `"bottom"` by pinning, a number by assigning `scrollTop`. This replaces the "zero means bottom" encoding, which no longer holds. Restoring happens in `onSettled`, before the observer's first callback.
- **Ownership:** no new timers or retries. The observer is owned by the view and disconnected on cleanup. Race: a scroller resize while scrolled up does nothing; resizing while following re-pins.
- **Test harness:** the fake harness needs no change. A `wait <ms>` turn adds the reply row (and its pieces, 50ms apart) below the viewport after the user has scrolled up, which is enough growth to observe drift.

## Check your assumptions

1. **The view holds still while scrolled up.**
   - **Plan:** while scrolled up from the bottom, new output arrives below and nothing on screen moves; the user keeps reading where they were, and Jump to bottom shows. Scrolling to the bottom resumes following.
   - **Alternative:** none worth taking; the current requirement text already implies it.

   Proposed requirement wording is in Requirement changes; the user may keep or edit it.

## Test plan

- e2e, `session.spec.ts`, with `* { overflow-anchor: none; }` added (as the Thinking spec does) so the browser's anchoring cannot hide drift:
  - Extend "output does not follow while scrolled up": record a visible line's `boundingBox().y` after `scrollUp`, wait for the reply to appear, assert the y is unchanged and the reply is not in view. Fails on the current code.
  - "scrolling back to the bottom resumes following" and "Jump to bottom returns to the bottom and output follows again": also run with anchoring off; they already assert the reply ends in view.
  - New: composer resize while scrolled up does not move content (fill the prompt with many lines, assert y unchanged); the existing "resizing the composer keeps following" covers the following case.
  - "opening and closing a Thinking row keeps its summary in place" stays and must pass; add an assertion that the Jump to bottom button state matches (shown after opening at the bottom, gone after closing).
- e2e, `workspace.spec.ts:1148`: the scroll-position-across-split spec asserts a negative `scrollTop`; change it to assert a positive offset below the bottom (`scrollTop` below `scrollHeight - clientHeight`) and add the same check that a bottom-following transcript is still at the bottom after the split closes.

## Implementation plan

1. `style.css`: remove `column-reverse` from `.log`, rewrite the comment.
2. `sessionControl.ts`: `scroll: number | "bottom"`, default `"bottom"`; update the comment.
3. `SessionView.tsx`: `measure()`, `onScroll` stores to control, `ResizeObserver` in `onSettled`, restore, `toBottom`, simplified `keepRowInPlace` with `measure()`, comment updates.
4. Update the specs above; run `make e2e`, then check in headless Chrome through `make dev` with a long Haiku reply, with and without `overflow-anchor: none`.

## Requirement changes

- **Changed: Following output.** Old: "The transcript follows new output while it is scrolled to its bottom. Sending a prompt, or answering an approval or a question, returns it to its bottom." New: "The transcript follows new output while it is scrolled to its bottom. Scrolled up, it holds still while output arrives, so what the user is reading does not move. Sending a prompt, or answering an approval or a question, returns it to its bottom."
- Jump to bottom: unchanged.

## Documentation updates

None.
