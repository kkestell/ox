// The arithmetic of resizing a side column and placing a menu. No DOM here.

export type Point = { x: number; y: number };

/** A column's rendered width and the bounds its CSS gives it. */
export type Span = { width: number; min: number; max: number };

export type Range = { min: number; max: number };

/** How far an arrow key moves a handle. */
export const keyStep = 10;

/**
 * The range a resize may give a column: its own bounds, leaving the detail
 * at least its minimum width. It always holds the current width.
 */
export function widthRange(column: Span, detail: Span): Range {
  return {
    min: Math.min(column.min, column.width),
    max: Math.max(
      column.width,
      Math.min(column.max, column.width + detail.width - detail.min),
    ),
  };
}

/**
 * The width of a column after it grows by `travel` pixels from `start`, its
 * width when the resize started, within `range`.
 */
export function widthAfter(start: number, travel: number, range: Range) {
  return Math.min(range.max, Math.max(range.min, start + travel));
}

/** Where a menu of `size` opened at `at` fits within `viewport`. */
export function menuPosition(
  at: Point,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const place = (point: number, length: number, limit: number) =>
    Math.max(
      0,
      Math.min(
        limit - length,
        point + length <= limit ? point : point - length,
      ),
    );
  return {
    x: place(at.x, size.width, viewport.width),
    y: place(at.y, size.height, viewport.height),
  };
}
