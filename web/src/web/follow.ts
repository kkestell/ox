// Whether a transcript follows its newest entry, and where to scroll to keep
// the reader's place when it does not. No DOM here.
//
// The transcript scrolls in a `column-reverse` box, so a scroll position of 0
// is the end and older content has negative positions. Rows added above the
// reader keep their place for free; growth below the reader would push it up,
// which `measure` undoes from the growth its caller measures. The browser's
// own scroll anchoring is off, since not every browser has it.

/** A measurement of the scrolling box. */
export type Sample = {
  width: number;
  height: number;
  /** The most negative scroll position: the start of the content. */
  minTop: number;
  top: number;
};

/**
 * Why the box is measured: an ordinary scroll, resize, or content change; a
 * box shown again after being hidden; a row the reader opened or closed; or
 * the reader asking to jump to the end, or to a part of the content, where
 * they then stay.
 */
export type Cause = "measure" | "reveal" | "disclosure" | "jump" | "seek";

/** How close to the end, in pixels, still counts as at the end. */
const band = 8;

/**
 * How close to the start, in heights of the box, is near it: far enough that
 * older rows arrive before the reader does.
 */
const lead = 3;

/** One per visible transcript. */
export function transcriptFollow() {
  let previous: Sample | undefined;
  let following = true;
  /** The position asked for by the last write. */
  let requested = 0;
  /**
   * What rounding took from the last write. Browsers snap scroll positions to
   * whole pixels while rows grow by fractions, so a hold that dropped the
   * fraction would creep a little with every line a reply adds.
   */
  let owed = 0;

  /**
   * Where to scroll, if anywhere, after `sample`, given `growthBelow`, how
   * much the content below the reader's row grew since the last sample; and
   * whether to show the jump to the end, and whether the reader is near the
   * start.
   */
  function measure(sample: Sample, cause: Cause, growthBelow: number) {
    const clamp = (value: number) =>
      Math.min(0, Math.max(sample.minTop, value));
    const top = clamp(sample.top);
    let target = top;
    if (!previous || cause === "jump") {
      following = true;
      target = 0;
    } else if (cause === "seek") {
      following = false;
    } else {
      const moved = top !== clamp(previous.top);
      const resized =
        previous.width !== sample.width || previous.height !== sample.height;
      if (moved && cause === "measure") {
        // The reader's own scroll wins over layout changes in the same sample.
        following = top >= -band;
      } else {
        // Growth below the reader moves its row up and a taller box moves it
        // down; scroll by the difference to hold it where it was on screen.
        target = clamp(
          (moved ? top : previous.top + owed) +
            sample.height -
            previous.height -
            growthBelow,
        );
        if (cause === "disclosure") {
          following = target >= -band;
        } else if (resized || cause === "reveal" || growthBelow !== 0) {
          if (!resized && cause !== "reveal") following ||= target >= -band;
          if (following) target = 0;
        }
      }
    }
    previous = { ...sample, top };
    owed = 0;
    requested = target;
    return {
      write: target !== top ? target : undefined,
      show: !following,
      nearStart: target - sample.minTop <= lead * sample.height,
    };
  }

  /**
   * Records the position the browser accepted for the last write. A position
   * off by less than a pixel was rounded, and the next hold makes it up; one
   * further off was clamped, and stands.
   */
  function recordWrite(top: number) {
    if (!previous) return;
    previous.top = top;
    const rounded = requested - top;
    owed = Math.abs(rounded) < 1 ? rounded : 0;
  }

  return { measure, recordWrite };
}
