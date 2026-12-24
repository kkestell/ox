import { expect, test } from "bun:test";
import { pathOf, type Route, routeOf } from "../../src/web/route";

test("each route has an address of its own, which leads back to it", () => {
  const id = "a/b c";
  const routes: Route[] = [
    { kind: "none" },
    { kind: "session", id },
    { kind: "session", id, processes: true },
    { kind: "draft", id },
  ];
  expect(routes.map((route) => routeOf(pathOf(route)))).toEqual(routes);
  expect(new Set(routes.map(pathOf)).size).toBe(routes.length);
});
