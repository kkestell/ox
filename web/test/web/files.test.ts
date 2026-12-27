import { expect, test } from "bun:test";
import type { ChangedFile } from "../../src/shared/oxd";
import {
  changesByPath,
  childOf,
  inOrder,
  isMarkdown,
  parentOf,
  relative,
} from "../../src/web/files";

test("folders list first, and numbers in names go by value", () => {
  const entries = ["file10", "b", "file2", "A"].map((name) => ({
    name,
    folder: name === "b",
  }));
  expect(inOrder(entries).map(({ name }) => name)).toEqual([
    "b",
    "A",
    "file2",
    "file10",
  ]);
});

test("a folder has the change all in it share, or else is modified", () => {
  const changed = (path: string, change: ChangedFile["change"]) => ({
    path,
    change,
    from: null,
    lines: null,
  });
  const changes = changesByPath("/work", [
    changed("new/deep/a", "added"),
    changed("new/b", "added"),
    changed("old/a", "deleted"),
    changed("src/new/a", "added"),
    changed("src/b", "deleted"),
    changed("top", "modified"),
  ]);
  expect(Object.fromEntries(changes)).toEqual({
    "/work/new": "added",
    "/work/new/deep": "added",
    "/work/new/deep/a": "added",
    "/work/new/b": "added",
    "/work/old": "deleted",
    "/work/old/a": "deleted",
    "/work/src": "modified",
    "/work/src/new": "added",
    "/work/src/new/a": "added",
    "/work/src/b": "deleted",
    "/work/top": "modified",
  });
});

test("paths lead down from a folder and back, the root's too", () => {
  for (const folder of ["/", "/work/app"]) {
    expect(parentOf(childOf(folder, "a.ts"))).toBe(folder);
  }
  expect(relative("/work/app/src/a.ts", "/work/app")).toBe("src/a.ts");
  expect(relative("/work/apple/a.ts", "/work/app")).toBe("/work/apple/a.ts");
});

test("Markdown goes by its extension, in any case", () => {
  expect(["/a.md", "/b/README.MD", "/c.markdown"].every(isMarkdown)).toBe(true);
  expect(["/a.mdx", "/md", "/a.md/b.ts"].some(isMarkdown)).toBe(false);
});
