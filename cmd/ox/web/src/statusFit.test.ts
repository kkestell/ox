import { expect, test } from "vitest";
import { statusFit } from "./statusFit.ts";

test("gives up reset times before the effort level", () => {
  expect(statusFit(400, 400, 80)).toBe("full");
  expect(statusFit(399, 400, 80)).toBe("no-reset");
  expect(statusFit(320, 400, 80)).toBe("no-reset");
  expect(statusFit(319, 400, 80)).toBe("no-effort");
  expect(statusFit(100, 400, 80)).toBe("no-effort");
});

test("a row without reset times drops the effort level once it overflows", () => {
  expect(statusFit(200, 300, 0)).toBe("no-effort");
  expect(statusFit(300, 300, 0)).toBe("full");
});
