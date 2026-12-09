export type Sample = { width: number; height: number; content: number; top: number };
export type Cause = "measure" | "reveal" | "disclosure" | "jump";

// One instance per visible transcript, not per session in the store.
export function transcriptFollow() {
  let previous: Sample | undefined;
  let following = true;

  function measure(sample: Sample, cause: Cause) {
    const bottom = Math.max(0, sample.content - sample.height);
    const clamp = (top: number) => Math.min(bottom, Math.max(0, top));
    const top = clamp(sample.top);
    const near = bottom - top <= 8;
    let pin = false;

    if (!previous || cause === "jump") {
      following = true;
      pin = true;
    } else if (cause === "reveal") {
      pin = following;
    } else if (cause === "disclosure" || top !== clamp(previous.top)) {
      // Beyond the browser's clamp, movement wins even if a resize arrived first.
      following = near;
    } else if (previous.width !== sample.width || previous.height !== sample.height) {
      pin = following;
    } else if (previous.content !== sample.content) {
      following ||= near;
      pin = following;
    }

    previous = { ...sample, top };
    return { write: pin && top !== bottom ? bottom : undefined, show: !following };
  }

  function recordWrite(top: number) {
    if (previous) previous.top = top;
  }
  return { measure, recordWrite };
}
