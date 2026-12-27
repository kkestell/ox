import { expect, test } from "bun:test";
import {
  firstComparison,
  linesOf,
  placeOf,
  type Seen,
  unmergedText,
} from "../../src/web/repositories";
import type { Checkout } from "../../src/shared/oxd";

const checkout = (path: string, more: Partial<Checkout> = {}): Checkout => ({
  path,
  head: "main",
  changed: false,
  unmerged: 0,
  ...more,
});

const known = (...repositories: Checkout[][]) =>
  new Map(
    repositories.map((checkouts, index) => {
      const id = `${index}`;
      const seen: Seen = { id, base: "main", checkouts, scan: 1 };
      return [id, seen];
    }),
  );

test("a path is in the innermost checkout around it", () => {
  const repositories = known(
    [checkout("/work/app"), checkout("/work/app/trees/fix")],
    [checkout("/work/app/lib")],
  );
  const at = (path: string) => placeOf(repositories, path)?.checkout.path;
  expect(at("/work/app")).toBe("/work/app");
  expect(at("/work/app/src/web")).toBe("/work/app");
  expect(at("/work/app/trees/fix/src")).toBe("/work/app/trees/fix");
  expect(at("/work/app/lib")).toBe("/work/app/lib");
  expect(at("/work/app-fix")).toBeUndefined();
  expect(at("/work")).toBeUndefined();
});

test("changes open where there are some, and commits are counted", () => {
  const first = (more: Partial<Checkout>) =>
    firstComparison(checkout("/a", more));
  expect(first({})).toBe("uncommitted");
  expect(first({ changed: true, unmerged: 1 })).toBe("uncommitted");
  expect(first({ unmerged: 1 })).toBe("branch");
  const text = (unmerged: number) => {
    const place = placeOf(known([checkout("/a", { unmerged })]), "/a");
    return place && unmergedText(place);
  };
  expect(text(1)).toBe("1 commit not in main");
  expect(text(3)).toBe("3 commits not in main");
});

test("each line of a hunk has its number in the file that has it", () => {
  const lines = [" a", "-b", "-", "+c", " +d"];
  expect(linesOf({ old: 4, new: 9, lines })).toEqual([
    { kind: "same", number: 9, text: "a" },
    { kind: "removed", number: 5, text: "b" },
    { kind: "removed", number: 6, text: "" },
    { kind: "added", number: 10, text: "c" },
    { kind: "same", number: 11, text: "+d" },
  ]);
});
