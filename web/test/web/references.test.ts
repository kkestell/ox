import { expect, test } from "bun:test";
import {
  addressOf,
  fileAt,
  referenceInCode,
  referenceInLink,
} from "../../src/web/references";

test("code refers to a file if it has a folder, an extension or lines", () => {
  const at = (first: number, last = first) => ({ first, last });
  expect(referenceInCode("src/a.ts")).toEqual({
    path: "src/a.ts",
    lines: null,
  });
  const lines = [
    ["a.ts:28", "a.ts", at(28)],
    ["a.ts:28:5", "a.ts", at(28)],
    ["src/a.ts:28–40", "src/a.ts", at(28, 40)],
    ["~/a.ts:28-40", "~/a.ts", at(28, 40)],
    ["app/[id]/a.ts#L28-L40", "app/[id]/a.ts", at(28, 40)],
    ["Makefile:9-3", "Makefile", at(9)],
    ["a.ts:28–40,52–60", "a.ts", at(28, 40)],
    ["a.ts:28, 52-60, 71", "a.ts", at(28)],
  ] as const;
  for (const [text, path, shown] of lines) {
    expect(referenceInCode(text)).toEqual({ path, lines: shown });
  }
  const others = ["main", "src/", "v1.2", "a b.ts", "f(x.y)", "std::fs", ""];
  for (const text of [...others, "https://a.com/b.ts", "git@a.com:b/c.git"]) {
    expect(referenceInCode(text)).toBeNull();
  }
});

test("a link refers to a file without the section it names", () => {
  const path = (href: string) => referenceInLink(href).path;
  expect(path("docs/a%20b.md#part-1")).toBe("docs/a b.md");
  expect(path("100%.md")).toBe("100%.md");
  expect(referenceInLink("a.rs#L3")).toEqual({
    path: "a.rs",
    lines: { first: 3, last: 3 },
  });
});

test("an address leads back to its file and lines", () => {
  for (const lines of [null, { first: 3, last: 12 }]) {
    const file = { path: "/work/a b/100%/c#d?.ts", lines };
    expect(fileAt(addressOf(file.path, lines))).toEqual(file);
  }
});
