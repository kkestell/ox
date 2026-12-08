// Window is the run of a transcript's newest rows the view lays out, after
// OxKit's Window.swift. The view lays out every row in it, so its content has
// its exact height. While the view follows its bottom, it keeps a small
// window that grows to fill the viewport and leave room to scroll. Away from
// the bottom its first row holds, so rows that arrive below move nothing.
// ended extends it earlier for each scroll that ends in the upper half of its
// rows. Once the view lays out those rows, laidOut gives the offset that keeps
// the rows in view in place.
import { type Place, upperHalf } from "./follow.ts";

// step is how many earlier rows one extension adds.
export const step = 200;

// Following is the window while the view follows: a size, or, while it
// fills, its first row, which it keeps even across a batch of new rows, and
// the count at the last fit, used to rebase on release.
type Following = { kind: "sized"; capacity: number } | { kind: "filling"; start: number; capacity: number };

export type RowWindow = { minimum: number; following: Following; held?: number; extending: boolean };
export const newWindow = (minimum = step): RowWindow => ({
  minimum,
  following: { kind: "sized", capacity: minimum },
  extending: false,
});
export function startOf(w: RowWindow, count: number): number {
  const f = w.following;
  const start =
    f.kind === "sized" ? Math.max(0, count - f.capacity) : Math.min(f.start, Math.max(0, count - f.capacity));
  return Math.min(w.held ?? Infinity, start);
}
// Fit 1.5 viewports, keeping the first row until filling completes.
export function fit(w: RowWindow, height: number, viewport: number, count: number): RowWindow {
  if (w.held !== undefined || viewport <= 0) return w;
  const start = startOf(w, count);
  if (height < 1.5 * viewport) {
    const first = Math.max(0, start - w.minimum);
    return { ...w, following: { kind: "filling", start: first, capacity: Math.max(w.minimum, count - first) } };
  }
  return w.following.kind === "filling"
    ? { ...w, following: { kind: "sized", capacity: Math.max(w.minimum, count - start) } }
    : w;
}
export function hold(w: RowWindow, count: number): RowWindow {
  return w.held === undefined ? { ...w, held: startOf(w, count) } : w;
}
export function release(w: RowWindow, count: number): RowWindow {
  const following =
    w.following.kind === "filling" ? { ...w.following, start: Math.max(0, count - w.following.capacity) } : w.following;
  return { ...w, following, held: undefined, extending: false };
}
export function extend(w: RowWindow, place: Place, count: number): RowWindow {
  const start = startOf(w, count);
  if (!upperHalf(place) || start <= 0 || w.extending) return w;
  return { ...w, held: Math.max(0, start - step), extending: true };
}
export function laidOut(w: RowWindow, old: Place, next: Place): { window: RowWindow; top?: number } {
  if (!w.extending || next.height === old.height) return { window: w };
  return { window: { ...w, extending: false }, top: next.top + next.height - old.height };
}
