export function firstRow(count: number, retained = Infinity) {
  return Math.min(retained, Math.max(0, count - 32));
}

export function extendRows(first: number, fromStart: number, height: number) {
  return height > 0 && fromStart <= height ? Math.max(0, first - 16) : first;
}
