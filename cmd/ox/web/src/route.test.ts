import { describe, expect, it } from "vitest";
import { depth, fileName, none, parent, parseRoute, type Route, routeHash, sessionRoute } from "./route.ts";

const files: Route = { kind: "session", id: "Aa1", view: { kind: "files" } };
const file: Route = { kind: "session", id: "Aa1", view: { kind: "file", path: "docs/my notes/#1.md" } };
const chain: Route[] = [none, sessionRoute("Aa1"), files, file];

describe("route", () => {
  it("round-trips each level through its hash", () => {
    expect(chain.map(routeHash)).toEqual(["", "#Aa1", "#Aa1/files", "#Aa1/files/docs/my%20notes/%231.md"]);
    for (const route of chain) expect(parseRoute(routeHash(route))).toEqual(route);
  });

  it("reads an empty or malformed hash as none", () => {
    expect(parseRoute("")).toEqual(none);
    expect(parseRoute("#")).toEqual(none);
    expect(parseRoute("#%E0")).toEqual(none);
  });

  it("gives each level its depth and parent", () => {
    expect(chain.map(depth)).toEqual([0, 1, 2, 3]);
    expect(parent(file)).toEqual(files);
    expect(parent(files)).toEqual(sessionRoute("Aa1"));
    expect(parent(sessionRoute("Aa1"))).toEqual(none);
    expect(parent(none)).toEqual(none);
  });

  it("opens a local draft one level above the sidebar", () => {
    const draft = { kind: "draft", id: "slot #1" } as const;
    expect(routeHash(draft)).toBe("#new/slot%20%231");
    expect(parseRoute(routeHash(draft))).toEqual(draft);
    expect(depth(draft)).toBe(1);
    expect(parent(draft)).toEqual(none);
    expect(parseRoute("#new/")).toEqual(none);
    expect(parseRoute("#new/id/files")).toEqual(none);
  });

  it("names a file by its last segment", () => {
    expect(fileName("docs/README.md")).toBe("README.md");
    expect(fileName("README.md")).toBe("README.md");
  });
});
