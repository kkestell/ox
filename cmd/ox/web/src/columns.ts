// Edge is the edge of its column a handle sits on: the sidebar's end, the
// inspector's start.
export type Edge = "start" | "end";

// Span is a column's rendered width and the bounds its CSS gives it.
export type Span = { width: number; min: number; max: number };

export type Range = { min: number; max: number };

// keyStep is how far an arrow key moves a handle.
export const keyStep = 10;

// widthRange is the range a resize may give a column: its own bounds, leaving
// the detail at least its minimum width. It always holds the current width.
export function widthRange(column: Span, detail: Span): Range {
  return {
    min: Math.min(column.min, column.width),
    max: Math.max(column.width, Math.min(column.max, column.width + detail.width - detail.min)),
  };
}

// widthAfter is the column's width after its handle travels travel pixels
// rightward from where the resize started at width start, within range.
export function widthAfter(start: number, travel: number, edge: Edge, range: Range): number {
  const width = edge === "end" ? start + travel : start - travel;
  return Math.min(range.max, Math.max(range.min, width));
}
