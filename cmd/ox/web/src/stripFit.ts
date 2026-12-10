export type StripFit = "full" | "no-effort" | "no-percent";

// Past the last fit the model name truncates; the meter stays reachable.
export function stripFit(available: number, full: number, effort: number): StripFit {
  if (full <= available) return "full";
  if (full - effort <= available) return "no-effort";
  return "no-percent";
}
