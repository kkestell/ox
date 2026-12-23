import { expect, test } from "bun:test";
import { pathOf, routeKey, routeOf } from "../../src/web/route";

test("the address of a session or draft leads back to it", () => {
  for (const kind of ["session", "draft"] as const) {
    const route = { kind, id: "a/b c" };
    expect(routeOf(pathOf(route))).toEqual(route);
  }
  expect(routeOf("/")).toEqual({ kind: "none" });
  expect(routeKey({ kind: "draft", id: "x" })).not.toBe(
    routeKey({ kind: "session", id: "x" }),
  );
});
