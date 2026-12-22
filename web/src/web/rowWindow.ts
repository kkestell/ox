// Which of a transcript's rows are mounted: the newest few, and more as the
// reader nears the oldest mounted one. A history only grows while it is
// shown, so a row once mounted stays. No DOM here.

/** How many of the newest rows a transcript mounts at first. */
const initialRows = 32;

/** How many older rows it mounts each time the reader nears the top. */
const moreRows = 16;

/** The index of the first row a transcript of `count` mounts at first. */
export function firstRow(count: number) {
  return Math.max(0, count - initialRows);
}

/**
 * The first mounted row after the reader moves to `fromStart` pixels below
 * the start of the mounted rows, in a viewport `height` tall: older rows
 * once the start is within a screen, else `first` unchanged.
 */
export function extendRows(first: number, fromStart: number, height: number) {
  return height > 0 && fromStart <= height
    ? Math.max(0, first - moreRows)
    : first;
}
