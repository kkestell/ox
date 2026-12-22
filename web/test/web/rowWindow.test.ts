import { expect, test } from "bun:test";
import { extendRows, firstRow } from "../../src/web/rowWindow";

test("the newest 32 mount first", () => {
  expect(firstRow(0)).toBe(0);
  expect(firstRow(12)).toBe(0);
  expect(firstRow(90)).toBe(58);
});

test("16 more mount within a screen of the start, stopping at the first row", () => {
  expect(extendRows(18, 401, 400)).toBe(18);
  expect(extendRows(18, 0, 0)).toBe(18);
  const next = extendRows(18, 400, 400);
  expect(next).toBe(2);
  expect(extendRows(next, 600, 800)).toBe(0);
  expect(extendRows(0, 0, 800)).toBe(0);
});
