import { describe, expect, test } from "vitest";
import { widthAfter, widthRange } from "./columns.ts";

describe("widthAfter", () => {
  const range = { min: 200, max: 400 };

  test("adds travel at the end edge and subtracts it at the start edge", () => {
    expect(widthAfter(280, 40, "end", range)).toBe(320);
    expect(widthAfter(280, 40, "start", range)).toBe(240);
  });

  test("clamps to the range", () => {
    expect(widthAfter(280, 500, "end", range)).toBe(400);
    expect(widthAfter(280, -500, "end", range)).toBe(200);
    expect(widthAfter(280, 500, "start", range)).toBe(200);
  });
});

describe("widthRange", () => {
  const column = { width: 280, min: 220, max: 400 };

  test("caps the max at the column's max when the detail has room", () => {
    expect(widthRange(column, { width: 1000, min: 240, max: Infinity })).toEqual({ min: 220, max: 400 });
  });

  test("caps the max where the detail keeps its min when the detail is narrow", () => {
    expect(widthRange(column, { width: 300, min: 240, max: Infinity })).toEqual({ min: 220, max: 340 });
  });

  test("holds a current width outside the column's bounds", () => {
    expect(widthRange({ width: 200, min: 220, max: 400 }, { width: 240, min: 240, max: Infinity })).toEqual({
      min: 200,
      max: 200,
    });
    expect(widthRange({ width: 450, min: 220, max: 400 }, { width: 1000, min: 240, max: Infinity })).toEqual({
      min: 220,
      max: 450,
    });
  });
});
