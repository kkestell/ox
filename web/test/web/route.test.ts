import { expect, test } from "bun:test";
import { pathOf, type Route, routeOf } from "../../src/web/route";

test("each route has an address of its own, which leads back to it", () => {
  const id = "a/b c";
  const routes: Route[] = [
    { kind: "none" },
    { kind: "session", id },
    { kind: "session", id, panel: "files" },
    { kind: "session", id, panel: "files", file: "/work/a b/c%.ts" },
    {
      kind: "session",
      id,
      panel: "files",
      file: "/work/a b/c%.ts",
      lines: { first: 3, last: 12 },
    },
    { kind: "session", id, panel: "processes" },
    { kind: "session", id, panel: "changes" },
    { kind: "draft", id },
  ];
  expect(routes.map((route) => routeOf(pathOf(route)))).toEqual(routes);
  expect(new Set(routes.map(pathOf)).size).toBe(routes.length);
});
