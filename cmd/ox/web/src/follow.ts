export type Sample = { width: number; height: number; content: number; top: number };
export type Cause = "layout" | "reveal" | "reader" | "scroll" | "end" | "disclosure" | "jump";
type Mode = "following" | "displaced" | "scrolling" | "away";

// One instance per visible transcript, not per session in the store.
export function transcriptFollow() {
  let previous: Sample | undefined;
  let mode: Mode = "following";

  return (sample: Sample, cause: Cause) => {
    const bottom = Math.max(0, sample.content - sample.height);
    const top = Math.min(bottom, Math.max(0, sample.top));
    const near = bottom - top <= 8;
    const settled = near ? "following" : "away";
    let pin = false;

    if (!previous || cause === "jump") {
      mode = "following";
      pin = true;
    } else if (cause === "disclosure") {
      mode = settled;
    } else if (cause === "reveal") {
      if (mode === "scrolling") mode = settled;
      pin = mode === "following";
    } else if (cause === "reader" && top !== Math.min(previous.top, bottom)) {
      // Motion beyond browser clamping takes precedence over concurrent layout.
      mode = "scrolling";
    } else if (previous.width !== sample.width || previous.height !== sample.height) {
      // Browser clamping can send scroll before the resize observer runs.
      pin = mode === "following";
    } else if (previous.content !== sample.content) {
      if (near && mode !== "scrolling") mode = "following";
      pin = mode === "following";
    } else if (top !== previous.top) {
      if (mode !== "scrolling") {
        if (near) mode = "following";
        else if (top < previous.top && mode !== "away") {
          mode = mode === "displaced" || top === 0 ? "away" : "displaced";
        }
      }
    }
    if (cause === "end" && mode === "scrolling") mode = settled;

    const write = pin && top !== bottom ? bottom : undefined;
    previous = { ...sample, top: write ?? top };
    return { write, show: mode === "away" || (mode === "scrolling" && !near) };
  };
}
