import { expect, it } from "vitest";
import { extendRows, firstRow } from "./rowWindow.ts";

it("opens the available suffix and retains admitted rows across appends and replacements", () => {
  expect(firstRow(0)).toBe(0);
  expect(firstRow(12)).toBe(0);
  const first = firstRow(90);
  expect(first).toBe(58);
  expect(firstRow(110, first)).toBe(first);
  const replaced = firstRow(47, first);
  expect(replaced).toBe(15);
  expect(firstRow(90, replaced)).toBe(replaced);
});

it("fills within one visible screen of the start, stopping at row zero", () => {
  expect(extendRows(18, 401, 400)).toBe(18);
  expect(extendRows(18, 0, 0)).toBe(18);
  const next = extendRows(18, 400, 400);
  expect(next).toBe(2);
  expect(extendRows(next, 600, 800)).toBe(0);
  expect(extendRows(0, 0, 800)).toBe(0);
});
