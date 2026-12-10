import { expect, it } from "vitest";
import { draftTitle } from "./drafts.ts";
import type { ListedSession, Workspace } from "./protocol.ts";
import {
  canUnarchive,
  emptyText,
  noneCollapsed,
  type Section,
  type SidebarRow,
  sessionMark,
  sessionMenu,
  shortAge,
  sidebarGroups,
  titleEmphasis,
  toggleCollapsed,
  toggleFamily,
  workspaceMenu,
} from "./sidebar.ts";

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
const none = new Set<string>();
const opened = (...ids: string[]) => ids.reduce(toggleFamily, none);
// rows writes each row as its ID, with a leading "." per depth and a trailing
// "+" for a closed family or "-" for an open one.
const row = ({ session, depth, family }: SidebarRow) =>
  ".".repeat(depth) + session.session_id + (family === "closed" ? "+" : family === "open" ? "-" : "");
const rows = (listing: Workspace[], section: Section, openFamilies: ReadonlySet<string> = none) =>
  sidebarGroups(listing, section, noneCollapsed, openFamilies).map((g) => [g.name, g.rows.map(row)]);

it("sorts workspaces like Finder, breaking equal names by full path", () => {
  const list = ["/w", "/Beta", "/alpha/", "/a10", "/a9", "/z/app", "/a/app/"].map((path) => workspace(path));
  const groups = sidebarGroups(list, "workspaces", noneCollapsed, none);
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
    ["a", ["p2", "p1", "new", "old+"]],
    ["b", []],
    ["c", []],
  ]);
  expect(rows([], "workspaces")).toEqual([]);
  expect(emptyText("workspaces")).toBe("No Workspaces");
});

it("puts nonblank drafts newest first, includes draft-only Active groups, and omits them from Archived", () => {
  const form = { workspace_id: "/a", worktree: true, harness: "pi", model: "m", effort: "", permission_mode: "auto" };
  const draft = (id: string, text: string) => ({ id, text, form });
  const drafts = new Map([draft("old", "first"), draft("new", "second"), draft("blank", " \n ")].map((d) => [d.id, d]));
  drafts.set("old", draft("old", " \n Edited first\nother"));
  const listing = [workspace("/a")];
  const groups = (section: Section) => sidebarGroups(listing, section, noneCollapsed, none, drafts);
  expect(groups("active")[0].drafts.map((d) => d.id)).toEqual(["new", "old"]);
  expect(groups("workspaces")[0].drafts.map(draftTitle)).toEqual(["second", "Edited first"]);
  expect(groups("archived")).toEqual([]);
  const collapsed = toggleCollapsed(noneCollapsed, "active", "/a");
  expect(sidebarGroups(listing, "active", collapsed, none, drafts)).toEqual([
    { id: "/a", name: "a", collapsed: true, toggles: true, rows: [], drafts: [] },
  ]);
});

it("lists children beneath their parent, oldest first, in closed families", () => {
  const listing = [
    workspace("/a", [
      session("p"),
      session("c1", { child: child("p") }),
      session("g", { child: child("c1") }),
      session("c2", { child: child("p") }),
      session("c3", { archived: true, child: child("p") }),
    ]),
  ];
  expect(rows(listing, "workspaces")).toEqual([["a", ["p+"]]]);
  expect(rows(listing, "workspaces", opened("p"))).toEqual([["a", ["p-", ".c1+", ".c2", ".c3"]]]);
  expect(rows(listing, "workspaces", opened("p", "c1"))).toEqual([["a", ["p-", ".c1-", "..g", ".c2", ".c3"]]]);
});

it("a closed family shows the path to each waiting descendant", () => {
  const listing = [
    workspace("/a", [
      session("p"),
      session("c", { child: child("p") }),
      session("g", { state: "requires_action", child: child("c") }),
      session("g2", { child: child("c") }),
      session("s", { child: child("p") }),
      session("q"),
      session("asks", { archived: true, state: "requires_action", child: child("q") }),
    ]),
  ];
  expect(rows(listing, "workspaces")).toEqual([["a", ["q+", "p+", ".c+", "..g"]]]);
  expect(rows(listing, "workspaces", opened("p"))).toEqual([["a", ["q+", "p-", ".c+", "..g", ".s"]]]);
  expect(rows(listing, "workspaces", opened("p", "c"))).toEqual([["a", ["q+", "p-", ".c-", "..g", "..g2", ".s"]]]);
});

it("keeps pinned or active families in Active; running and unread paths survive closed families", () => {
  const quiet = workspace("/b", [
    session("nap"),
    session("archived kid", { archived: true, state: "idle", child: child("nap") }),
    session("parked kid", { child: child("nap") }),
  ]);
  const listing = [
    workspace("/a", [
      session("pin", { pinned: true }),
      session("pin kid", { child: child("pin") }),
      session("idle", { state: "idle" }),
      session("run", { state: "running" }),
      session("bg", { state: "background" }),
      session("wait", { state: "requires_action" }),
      session("p"),
      session("c", { state: "running", child: child("p") }),
      session("g"),
      session("gc", { child: child("g") }),
      session("ggc", { state: "running", child: child("gc") }),
      session("archived pin", { archived: true, pinned: true, state: "idle", unread: 4 }),
      session("archived child", { archived: true, unread: 4, child: child("archived pin") }),
      session("top", { state: "running" }),
      session("top idle", { state: "idle", child: child("top") }),
      session("top background", { state: "background", child: child("top") }),
      session("top unread", { state: "background", unread: 4, child: child("top") }),
      session("top parked", { child: child("top") }),
      session("top archived", { archived: true, state: "idle", unread: 4, child: child("top") }),
      session("q"),
      session("ask", { state: "requires_action", child: child("q") }),
    ]),
    quiet,
    workspace("/c", [
      session("unread root", { unread: 4 }),
      session("unread parent"),
      session("unread child", { child: child("unread parent") }),
      session("unread grandchild", { unread: 4, child: child("unread child") }),
      session("quiet sibling", { child: child("unread child") }),
    ]),
  ];
  expect(rows(listing, "active")).toEqual([
    ["a", ["pin", "q+", ".ask", "top+", ".top unread", "g+", ".gc+", "..ggc", "p+", ".c", "wait", "bg", "run", "idle"]],
    ["c", ["unread parent+", ".unread child+", "..unread grandchild", "unread root"]],
  ]);
  expect(rows(listing, "active", opened("p", "g", "gc", "top", "unread parent", "unread child"))).toEqual([
    [
      "a",
      [
        "pin",
        "q+",
        ".ask",
        "top-",
        ".top idle",
        ".top background",
        ".top unread",
        "g-",
        ".gc-",
        "..ggc",
        "p-",
        ".c",
        "wait",
        "bg",
        "run",
        "idle",
      ],
    ],
    ["c", ["unread parent-", ".unread child-", "..unread grandchild", "unread root"]],
  ]);
  expect(rows(listing, "workspaces")).toEqual([
    ["a", ["pin+", "q+", ".ask", "top+", "g+", "p+", "wait", "bg", "run", "idle"]],
    ["b", ["nap+"]],
    ["c", ["unread parent+", "unread root"]],
  ]);
  expect(rows(listing, "archived")).toEqual([["a", ["archived pin+"]]]);
  expect(rows(listing, "archived", opened("archived pin"))).toEqual([["a", ["archived pin-", ".archived child"]]]);
  const read = { ...listing[2], sessions: listing[2].sessions.map((s) => ({ ...s, unread: undefined })) };
  expect(rows([quiet, read], "active")).toEqual([]);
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
  expect(rows(listing, "archived")).toEqual([["a", ["p", "new", "old+"]]]);
  expect(rows(listing, "archived", opened("old"))).toEqual([["a", ["p", "new", "old-", ".kid"]]]);
  expect(rows([listing[1]], "archived")).toEqual([]);
  expect(emptyText("archived")).toBe("No Archived Sessions");
});

it("keeps the viewed session in Active once it is read", () => {
  const listing = [
    workspace("/a", [
      session("read"),
      session("p"),
      session("kid", { child: child("p") }),
      session("gone", { archived: true }),
    ]),
  ];
  const active = (selected: string, collapsed = noneCollapsed) =>
    sidebarGroups(listing, "active", collapsed, none, new Map(), selected).flatMap((g) => g.rows.map(row));
  expect(active("read")).toEqual(["read"]);
  expect(active("read", toggleCollapsed(noneCollapsed, "active", "/a"))).toEqual(["read"]);
  expect(active("kid")).toEqual(["p+", ".kid"]);
  expect(active("gone")).toEqual([]);
  expect(active("other")).toEqual([]);
});

it("shares collapsed workspaces between Workspaces and Active but not Archived", () => {
  const listing = [
    workspace("/a", [
      session("idle", { state: "idle" }),
      session("pin", { pinned: true }),
      session("old", { archived: true, unread: 4 }),
      session("unread", { unread: 4 }),
      session("p"),
      session("running", { state: "running", child: child("p") }),
      session("waiting", { state: "requires_action", child: child("p") }),
      session("idle child", { state: "idle", child: child("p") }),
    ]),
  ];
  let collapsed = toggleCollapsed(noneCollapsed, "workspaces", "/a");
  const group = (section: Section) => sidebarGroups(listing, section, collapsed, opened("p"))[0];
  expect(group("active")).toMatchObject({ collapsed: true, toggles: true });
  expect(group("active").rows.map(row)).toEqual(["p-", ".running", "unread"]);
  expect(group("workspaces")).toMatchObject({ collapsed: true, toggles: true, rows: [] });
  expect(group("archived").collapsed).toBe(false);
  expect(group("archived").rows.map(row)).toEqual(["old"]);
  collapsed = toggleCollapsed(collapsed, "archived", "/a");
  collapsed = toggleCollapsed(collapsed, "active", "/a");
  expect(group("active").rows.map(row)).toEqual(["pin", "p-", ".running", ".waiting", ".idle child", "unread", "idle"]);
  expect(group("workspaces").collapsed).toBe(false);
  expect(group("archived")).toMatchObject({ collapsed: true, toggles: true, rows: [] });
});

it("marks a row with the first of waiting, running, unread, background, and age", () => {
  const mark = (fields: Partial<ListedSession>) => sessionMark(session("s", fields));
  expect(mark({ state: "requires_action", unread: 4 })).toBe("waiting");
  expect(mark({ state: "running", unread: 4 })).toBe("running");
  expect(mark({ state: "background", unread: 4 })).toBe("unread");
  expect(mark({ state: "idle", unread: 4 })).toBe("unread");
  expect(mark({ state: "parked", unread: 4 })).toBe("unread");
  expect(mark({ state: "background" })).toBe("background");
  expect(mark({ state: "idle" })).toBe("age");
  expect(mark({ state: "parked" })).toBe("age");
  expect(mark({ archived: true, state: "requires_action" })).toBe("age");
  expect(mark({ archived: true, state: "running", unread: 4 })).toBe("unread");
  expect(mark({ archived: true, state: "background" })).toBe("age");
});

it("bolds pinned, waiting, and unread titles, and shimmers only waiting and unread ones", () => {
  const emphasis = (fields: Partial<ListedSession>) => titleEmphasis(session("s", fields));
  expect(emphasis({ state: "requires_action" })).toBe("shimmer");
  expect(emphasis({ state: "idle", unread: 4 })).toBe("shimmer");
  expect(emphasis({ archived: true, state: "parked", unread: 4 })).toBe("shimmer");
  expect(emphasis({ pinned: true, state: "idle" })).toBe("bold");
  expect(emphasis({ pinned: true, state: "running", unread: 4 })).toBe("bold");
  expect(emphasis({ pinned: true, state: "requires_action" })).toBe("shimmer");
  expect(emphasis({ state: "running", unread: 4 })).toBeUndefined();
  expect(emphasis({ state: "background" })).toBeUndefined();
  expect(emphasis({ state: "parked" })).toBeUndefined();
  expect(emphasis({ archived: true, state: "requires_action" })).toBeUndefined();
});

it("lists a session's menu", () => {
  const menu = (id: string, ...sessions: ListedSession[]) =>
    sessionMenu([workspace("/a", sessions)], id)?.items.map((i) => i.action + (i.disabled ? " (disabled)" : ""));
  const root = session("root", { state: "idle" });
  const kid = session("kid", { child: child("root"), state: "background" });
  const leaf = session("leaf", { child: child("kid") });
  const archived = { ...kid, archived: true };
  const family = (s: ListedSession) => menu("root", root, kid, s);
  expect(menu("missing", root)).toBeUndefined();
  expect(menu("root", root)).toEqual(["pin", "rename", "archive", "delete"]);
  expect(menu("root", { ...root, pinned: true, state: "running" })).toEqual([
    "unpin",
    "rename",
    "archive (disabled)",
    "delete",
  ]);
  expect(menu("root", { ...root, paused: true })).toContain("resume");
  expect(menu("kid", root, { ...kid, paused: true })).toContain("resume");
  expect(menu("kid", root, { ...archived, paused: true })).not.toContain("resume");
  expect(menu("root", root, archived)).toContain("delete");
  expect(family(leaf)).toContain("archive");
  expect(family({ ...leaf, state: "requires_action" })).toContain("archive (disabled)");
  expect(menu("kid", root, kid, { ...leaf, state: "running" })).toEqual(["archive (disabled)", "delete"]);
  expect(menu("leaf", root, kid, leaf)).toEqual(["archive", "delete"]);
  const shelved = { ...root, archived: true };
  expect(menu("root", shelved)).toEqual(["pin", "rename", "unarchive", "delete"]);
  expect(menu("kid", root, archived)).toEqual(["unarchive", "delete"]);
  expect(menu("kid", shelved, archived)).toEqual(["unarchive (disabled)", "delete"]);
  expect(canUnarchive([workspace("/a", [shelved, archived])], shelved)).toBe(true);
  expect(canUnarchive([workspace("/a", [root, archived])], archived)).toBe(true);
  expect(canUnarchive([workspace("/a", [shelved, archived])], archived)).toBe(false);
});

it("offers Remove Workspace… only for a workspace with no sessions", () => {
  const listing = [
    workspace("/empty"),
    workspace("/attic", [session("shelved", { archived: true })]),
    workspace("/busy", [session("live", { state: "idle" })]),
  ];
  const removable = (id: string) => workspaceMenu(listing, id)?.removable;
  expect(removable("/empty")).toBe(true);
  expect(removable("/attic")).toBe(false);
  expect(removable("/busy")).toBe(false);
  expect(workspaceMenu(listing, "/busy")?.workspace).toBe(listing[2]);
  expect(workspaceMenu(listing, "/gone")).toBeUndefined();
});

it("writes an age in its largest whole unit", () => {
  const minute = 60_000;
  const day = 24 * 60 * minute;
  const age = (ms: number) => shortAge("1970-01-01T00:00:00.000Z", ms);
  expect(age(59_000)).toBe("now");
  expect(age(-5 * minute)).toBe("now");
  expect(age(2 * minute)).toBe("2m");
  expect(age(59 * minute + 59_000)).toBe("59m");
  expect(age(270 * minute)).toBe("4h");
  expect(age(2 * day + 23 * 60 * minute)).toBe("2d");
  expect(age(15 * day)).toBe("2w");
  expect(age(364 * day)).toBe("52w");
  expect(age(800 * day)).toBe("2y");
});
