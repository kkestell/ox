import { expect, test } from "vitest";
import { stripFit } from "./stripFit.ts";

test("drops effort first, then the meter's percent", () => {
  expect(stripFit(400, 400, 80)).toBe("full");
  expect(stripFit(399, 400, 80)).toBe("no-effort");
  expect(stripFit(320, 400, 80)).toBe("no-effort");
  expect(stripFit(319, 400, 80)).toBe("no-percent");
  expect(stripFit(299, 300, 0)).toBe("no-percent");
});
