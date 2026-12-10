import { expect, it } from "vitest";
import { formatElapsed } from "./clock.ts";

it.each([
  [0, "0s"],
  [12_400, "12s"],
  [65_000, "1m 5s"],
  [3_723_000, "1h 2m 3s"],
  [-2_000, "0s"],
] as const)("formats %i ms as %s", (ms, text) => expect(formatElapsed(ms)).toBe(text));
