import { expect, it } from "vitest";
import { menuPosition } from "./menu.ts";

it("places a menu at its point, flipped to stay on screen", () => {
  const place = (x: number, y: number) =>
    menuPosition({ x, y }, { width: 80, height: 50 }, { width: 120, height: 100 });
  expect(place(40, 50)).toEqual({ x: 40, y: 50 });
  expect(place(100, 20)).toEqual({ x: 20, y: 20 });
  expect(place(30, 75)).toEqual({ x: 30, y: 25 });
  expect(place(60, 80)).toEqual({ x: 0, y: 30 });
  expect(
    menuPosition(
      { x: 100, y: 170 },
      { width: 80, height: 50 },
      { width: 120, height: 100, offsetTop: 80, offsetLeft: 20 },
    ),
  ).toEqual({ x: 20, y: 120 });
});
