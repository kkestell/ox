import { expect, test } from "bun:test";
import { pathOf, routeKey, routeOf } from "../../src/web/route";

test("a session's address survives a reload; a draft's does not", () => {
  const id = "a/b c";
  expect(routeOf(pathOf({ kind: "session", id }))).toEqual({
    kind: "session",
    id,
  });
  expect(pathOf({ kind: "draft", id: "d" })).toBe("/");
  expect(routeOf("/")).toEqual({ kind: "none" });
  expect(routeOf("/session/%E0%A4%A")).toEqual({ kind: "none" });
  expect(routeKey({ kind: "draft", id: "x" })).not.toBe(
    routeKey({ kind: "session", id: "x" }),
  );
});
