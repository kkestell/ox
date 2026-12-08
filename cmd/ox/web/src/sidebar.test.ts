import { expect, it } from "vitest";
import type { ListedSession, Workspace } from "./protocol.ts";
import { emptyText, noneCollapsed, type Section, sidebarGroups, toggleCollapsed } from "./sidebar.ts";

const workspace = (path: string, sessions: ListedSession[] = []): Workspace => ({
  workspace_id: path,
  path,
  created_at: "",
  sessions,
});
const session = (id: string, fields: Partial<ListedSession> = {}): ListedSession => ({
  session_id: id,
  label: id,
  state: "parked",
  harness: "pi",
  created_at: "",
  directory: "/a",
  ...fields,
});
const child = (parent: string) => ({ parent_id: parent, name: "child", title: "Child" });
const rows = (listing: Workspace[], section: Section) =>
  sidebarGroups(listing, section, noneCollapsed).map((g) => [g.name, g.sessions.map((s) => s.session_id)]);

it("sorts workspaces like Finder, breaking equal names by full path", () => {
  const list = ["/w", "/Beta", "/alpha/", "/a10", "/a9", "/z/app", "/a/app/"].map((path) => workspace(path));
  const groups = sidebarGroups(list, "workspaces", noneCollapsed);
  expect(groups.map((g) => g.name)).toEqual(["a9", "a10", "alpha", "app", "app", "Beta", "w"]);
  expect(groups.filter((g) => g.name === "app").map((g) => g.id)).toEqual(["/a/app/", "/z/app"]);
});

it("lists top-level sessions pinned first, newest first within each tier", () => {
  const listing = [
    workspace("/a", [
      session("old"),
      session("p1", { pinned: true }),
      session("new"),
      session("p2", { pinned: true }),
      session("kid", { child: child("old") }),
      session("archived", { archived: true }),
    ]),
    workspace("/b"),
    workspace("/c", [session("archived2", { archived: true })]),
  ];
  expect(rows(listing, "workspaces")).toEqual([
    ["a", ["p2", "p1", "new", "old"]],
    ["b", []],
    ["c", []],
  ]);
  expect(rows([], "workspaces")).toEqual([]);
  expect(emptyText("workspaces")).toBe("No Workspaces");
});

it("keeps pinned or live families in Active; a live descendant counts at any depth", () => {
  const quiet = workspace("/b", [
    session("nap"),
    session("archived kid", { archived: true, state: "idle", child: child("nap") }),
    session("parked kid", { child: child("nap") }),
  ]);
  const listing = [
    workspace("/a", [
      session("pin", { pinned: true }),
      session("idle", { state: "idle" }),
      session("run", { state: "running" }),
      session("bg", { state: "background" }),
      session("wait", { state: "requires_action" }),
      session("p"),
      session("c", { state: "running", child: child("p") }),
      session("g"),
      session("gc", { child: child("g") }),
      session("ggc", { state: "running", child: child("gc") }),
      session("archived pin", { archived: true, pinned: true, state: "idle" }),
    ]),
    quiet,
  ];
  expect(rows(listing, "active")).toEqual([["a", ["pin", "g", "p", "wait", "bg", "run", "idle"]]]);
  expect(rows([quiet], "active")).toEqual([]);
  expect(emptyText("active")).toBe("No Active Sessions");
});

it("lists only archived top-level sessions in Archived", () => {
  const listing = [
    workspace("/a", [
      session("p", { archived: true, pinned: true }),
      session("old", { archived: true }),
      session("new", { archived: true }),
      session("kid", { archived: true, child: child("old") }),
    ]),
    workspace("/b", [session("nap")]),
  ];
  expect(rows(listing, "archived")).toEqual([["a", ["p", "new", "old"]]]);
  expect(rows([listing[1]], "archived")).toEqual([]);
  expect(emptyText("archived")).toBe("No Archived Sessions");
});

it("shares collapsed workspaces between Workspaces and Active but not Archived", () => {
  const listing = [workspace("/a", [session("idle", { state: "idle" }), session("old", { archived: true })])];
  let collapsed = toggleCollapsed(noneCollapsed, "workspaces", "/a");
  const isCollapsed = (section: Section) => sidebarGroups(listing, section, collapsed)[0].collapsed;
  expect(isCollapsed("active")).toBe(true);
  expect(isCollapsed("archived")).toBe(false);
  collapsed = toggleCollapsed(collapsed, "archived", "/a");
  collapsed = toggleCollapsed(collapsed, "active", "/a");
  expect(isCollapsed("workspaces")).toBe(false);
  expect(isCollapsed("archived")).toBe(true);
});
