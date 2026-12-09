export type Sample = { width: number; height: number; minTop: number; top: number };
export type Cause = "measure" | "reveal" | "disclosure" | "jump";

// One instance per visible transcript, not per session in the store.
export function transcriptFollow() {
  let previous: Sample | undefined;
  let following = true;

  function measure(sample: Sample, cause: Cause, growthBelow: number) {
    const clamp = (value: number) => Math.min(0, Math.max(sample.minTop, value));
    const top = clamp(sample.top);
    let target = top;
    if (!previous || cause === "jump") {
      following = true;
      target = 0;
    } else {
      const moved = top !== clamp(previous.top);
      const resized = previous.width !== sample.width || previous.height !== sample.height;
      if (moved && cause === "measure") {
        // The reader's measured position wins over concurrent layout changes.
        following = top >= -8;
      } else {
        // A bottom origin holds prepends for free. Growth below the passage moves
        // it up; a taller viewport moves it down. Preserve its on-screen position.
        target = clamp((moved ? top : previous.top) + sample.height - previous.height - growthBelow);
        if (cause === "disclosure") {
          following = target >= -8;
        } else if (resized || cause === "reveal" || growthBelow !== 0) {
          if (!resized && cause !== "reveal") following ||= target >= -8;
          if (following) target = 0;
        }
      }
    }
    previous = { ...sample, top };
    return { write: target !== top ? target : undefined, show: !following };
  }

  function recordWrite(top: number) {
    if (previous) previous.top = top;
  }
  return { measure, recordWrite };
}
