// StatusFit is how much of the composer's status row shows. As the row
// narrows, it gives up the time until each usage window resets, then the
// effort level; past that, the model's name truncates.
export type StatusFit = "full" | "no-reset" | "no-effort";

// statusFit is the fullest fit whose width is within available. full is the
// row's width with everything shown, and reset the width the reset times
// take. Without the effort level the model's name truncates to fit.
export function statusFit(available: number, full: number, reset: number): StatusFit {
  if (full <= available) return "full";
  if (full - reset <= available) return "no-reset";
  return "no-effort";
}
