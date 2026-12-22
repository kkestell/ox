import { expect, test } from "bun:test";
import { menuPosition, widthAfter, widthRange } from "../../src/web/geometry";

test("a column resizes within its bounds and the detail's minimum", () => {
  const range = widthRange(
    { width: 280, min: 220, max: 400 },
    { width: 400, min: 320, max: Infinity },
  );
  expect(range).toEqual({ min: 220, max: 360 });
  expect(widthAfter(280, 500, range)).toBe(360);
  expect(widthAfter(280, -500, range)).toBe(220);
  // A window too narrow already never forces the column to jump.
  expect(
    widthRange(
      { width: 300, min: 220, max: 400 },
      { width: 200, min: 320, max: Infinity },
    ),
  ).toEqual({ min: 220, max: 300 });
});

test("a menu opens at the point, flipping to stay in the window", () => {
  const size = { width: 100, height: 50 };
  const viewport = { width: 500, height: 300 };
  expect(menuPosition({ x: 10, y: 10 }, size, viewport)).toEqual({
    x: 10,
    y: 10,
  });
  expect(menuPosition({ x: 450, y: 290 }, size, viewport)).toEqual({
    x: 350,
    y: 240,
  });
});
