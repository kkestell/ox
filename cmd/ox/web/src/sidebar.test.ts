import { expect, it } from "vitest";
import { draftTitle } from "./drafts.ts";
import type { ListedSession, Workspace } from "./protocol.ts";
import {
  canUnarchive,
  emptyText,
  headerMenu,
  noneCollapsed,
  type Section,
  type SidebarRow,
  sessionMenu,
  sessionStatus,
  shortAge,
  sidebarGroups,
  sidebarRuns,
  titleEmphasis,
  toggleCollapsed,
  toggleFamily,
  workspaceMenu,
  workspaceName,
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
const closed = (...ids: string[]) => ids.reduce(toggleFamily, none);
// rows writes each row as its ID, with a leading "." per depth and a trailing
// "+" for a closed family or "-" for an open one.
const row = ({ session, guides, family }: SidebarRow) =>
  ".".repeat(guides.length) + session.session_id + (family === "closed" ? "+" : family === "open" ? "-" : "");
const rows = (listing: Workspace[], section: Section, closedFamilies: ReadonlySet<string> = none) =>
  sidebarGroups(listing, section, noneCollapsed, closedFamilies).map((g) => [g.name, g.rows.map(row)]);

it("sorts workspaces like Finder, breaking equal names by full path", () => {
  const list = ["/w", "/Beta", "/alpha/", "/a10", "/a9", "/z/app", "/a/app/"].map((path) => workspace(path));
  list.push({ ...workspace("/zebra"), name: "Copper" });
  expect(workspaceName(workspace("/alpha/"))).toBe("alpha");
  const groups = sidebarGroups(list, "workspaces", noneCollapsed, none);
  expect(groups.map((g) => g.name)).toEqual(["a9", "a10", "alpha", "app", "app", "Beta", "Copper", "w"]);
  expect(groups.filter((g) => g.name === "app").map((g) => g.id)).toEqual(["/a/app/", "/z/app"]);
});

it("orders each pin tier by the root's own creation or last direct prompt", () => {
  const listing = [
    workspace("/a", [
      session("prompted", { sidebar_recency: 12 }),
      session("p1", { pinned: true, sidebar_recency: 9 }),
      session("p2", { pinned: true, sidebar_recency: 2 }),
      session("parent", { sidebar_recency: 10 }),
      session("agent-started", { sidebar_recency: 14 }),
      session("kid", { child: child("parent"), sidebar_recency: 15 }),
      session("archived", { archived: true }),
    ]),
    workspace("/b"),
    workspace("/c", [session("archived2", { archived: true })]),
  ];
  expect(rows(listing, "workspaces")).toEqual([
    ["a", ["p1", "p2", "agent-started", "prompted", "parent-", ".kid"]],
    ["b", []],
    ["c", []],
  ]);
  expect(rows([], "workspaces")).toEqual([]);
  expect(emptyText("workspaces")).toBe("No Workspaces");
});

it("puts nonblank drafts newest first in Workspaces and omits them from Archived", () => {
  const form = { workspace_id: "/a", worktree: true, harness: "pi", model: "m", effort: "", permission_mode: "auto" };
  const draft = (id: string, text: string) => ({ id, created: 0, text, form });
  const drafts = new Map([draft("old", "first"), draft("new", "second"), draft("blank", " \n ")].map((d) => [d.id, d]));
  drafts.set("old", draft("old", " \n Edited first\nother"));
  const listing = [workspace("/a")];
  const groups = (section: Section) => sidebarGroups(listing, section, noneCollapsed, none, drafts);
  expect(groups("workspaces")[0].drafts.map(draftTitle)).toEqual(["second", "Edited first"]);
  const title = (text: string) => draftTitle(draft("new", text));
  const full = "🌐".repeat(48);
  expect(title(`\u0085\r\n  ${full} \r\nother`)).toBe(full);
  expect(title(`${full}x`)).toBe(`${"🌐".repeat(47)}…`);
  expect(title(`${"a".repeat(46)}  more`)).toBe(`${"a".repeat(46)}…`);
  expect(title("\n \u00a0")).toBe("New Session");
  expect(groups("archived")).toEqual([]);
  const collapsed = toggleCollapsed(noneCollapsed, "workspaces", "/a");
  expect(sidebarGroups(listing, "workspaces", collapsed, none, drafts)).toEqual([
    { id: "/a", name: "a", collapsed: true, toggles: true, rows: [], drafts: [] },
  ]);
});

it("orders siblings newest first regardless of their own messages", () => {
  const listing = [
    workspace("/a", [
      session("p"),
      session("c1", { child: child("p"), sidebar_recency: 5 }),
      session("g", { child: child("c1"), sidebar_recency: 6 }),
      session("g2", { child: child("c1") }),
      session("c2", { child: child("p"), sidebar_recency: 4 }),
      session("c3", { archived: true, child: child("p") }),
    ]),
  ];
  expect(rows(listing, "workspaces", closed("p", "c1"))).toEqual([["a", ["p+"]]]);
  expect(rows(listing, "workspaces", closed("c1"))).toEqual([["a", ["p-", ".c3", ".c2", ".c1+"]]]);
  expect(rows(listing, "workspaces")).toEqual([["a", ["p-", ".c3", ".c2", ".c1-", "..g2", "..g"]]]);
});

it("runs each guide down to its level's last shown row and stems a row from its shown children", () => {
  const listing = [
    workspace("/a", [
      session("p"),
      session("c1", { child: child("p") }),
      session("c2", { child: child("p") }),
      session("g", { child: child("c2") }),
      session("q"),
    ]),
  ];
  // guides writes each row as its ID, its guides as "|" or " ", and "*" for a stem.
  const guides = (closedFamilies: ReadonlySet<string>) =>
    sidebarGroups(listing, "workspaces", noneCollapsed, closedFamilies)[0].rows.map(
      ({ session, guides, stem }) =>
        guides.map((runs) => (runs ? "|" : " ")).join("") + session.session_id + (stem ? "*" : ""),
    );
  expect(guides(none)).toEqual(["q", "p*", "|c2*", "| g", " c1"]);
  expect(guides(closed("c2"))).toEqual(["q", "p*", "|c2", " c1"]);
  expect(guides(closed("p"))).toEqual(["q", "p"]);
});

it("opens and closes runs of rows, and whole workspace lists, as the layout changes", () => {
  const listing = [
    workspace("/a", [
      session("p"),
      session("c1", { child: child("p") }),
      session("w", { state: "running", child: child("p") }),
      session("c2", { child: child("p") }),
      session("q"),
    ]),
    workspace("/b", [session("r")]),
  ];
  const layout = (closedFamilies: ReadonlySet<string>, ...collapsedIds: string[]) => ({
    closedFamilies,
    collapsed: collapsedIds.reduce((c, id) => toggleCollapsed(c, "workspaces", id), noneCollapsed),
  });
  const open = layout(none);
  // groups writes each group as its name, "+" or "-" when its whole list opens
  // or closes, and its runs: row IDs, after "+" when the run opens or "-" when
  // it closes, with "*" for an open family and "/" for a closed one.
  const groups = (from: ReturnType<typeof layout>, to: ReturnType<typeof layout>) => {
    const { groups, moving } = sidebarRuns(listing, "workspaces", from, to);
    const sign = (motion?: string) => (motion === "opening" ? "+" : motion === "closing" ? "-" : "");
    return {
      moving,
      groups: groups.map(({ name, motion, collapsed, runs }) => [
        name + sign(motion) + (collapsed ? " collapsed" : ""),
        ...runs.map(
          (run) =>
            sign(run.motion) +
            run.rows
              .map((r) => r.session.session_id + (r.family === "open" ? "*" : r.family === "closed" ? "/" : ""))
              .join(),
        ),
      ]),
    };
  };
  expect(groups(open, open)).toEqual({
    moving: false,
    groups: [
      ["a", "q,p*,c2,w,c1"],
      ["b", "r"],
    ],
  });
  expect(groups(layout(closed("p")), open)).toEqual({
    moving: true,
    groups: [
      ["a", "q,p*", "+c2", "w", "+c1"],
      ["b", "r"],
    ],
  });
  expect(groups(open, layout(closed("p")))).toEqual({
    moving: true,
    groups: [
      ["a", "q,p/", "-c2", "w", "-c1"],
      ["b", "r"],
    ],
  });
  expect(groups(open, layout(closed("q")))).toEqual({
    moving: false,
    groups: [
      ["a", "q,p*,c2,w,c1"],
      ["b", "r"],
    ],
  });
  expect(groups(open, layout(none, "/b"))).toEqual({
    moving: true,
    groups: [
      ["a", "q,p*,c2,w,c1"],
      ["b- collapsed", "r"],
    ],
  });
  expect(groups(layout(none, "/b"), open)).toEqual({
    moving: true,
    groups: [
      ["a", "q,p*,c2,w,c1"],
      ["b+", "r"],
    ],
  });
  expect(groups(layout(none, "/b"), layout(none, "/b"))).toEqual({
    moving: false,
    groups: [["a", "q,p*,c2,w,c1"], ["b collapsed"]],
  });
});

it("shows only the paths to unread, waiting, and running descendants through closed families", () => {
  const listing = [
    workspace("/a", [
      session("p"),
      session("c", { child: child("p") }),
      session("g", { state: "requires_action", child: child("c") }),
      session("g2", { child: child("c") }),
      session("s", { child: child("p") }),
      session("unread", { state: "running", unread: 8, child: child("s") }),
      session("running", { state: "running", child: child("s") }),
      session("archived", { archived: true, unread: 9, child: child("q") }),
      session("q"),
      session("asks", { archived: true, state: "requires_action", child: child("q") }),
    ]),
  ];
  expect(rows(listing, "workspaces", closed("p", "c", "s", "q"))).toEqual([
    ["a", ["q+", ".archived", "p+", ".s+", "..running", "..unread", ".c+", "..g"]],
  ]);
  expect(rows(listing, "workspaces", closed("p", "s", "q"))).toEqual([
    ["a", ["q+", ".archived", "p+", ".s+", "..running", "..unread", ".c-", "..g2", "..g"]],
  ]);
});

it("lists only archived top-level sessions in Archived", () => {
  const listing = [
    workspace("/a", [
      session("p", { archived: true, pinned: true }),
      session("old", { archived: true, sidebar_recency: 20 }),
      session("new", { archived: true }),
      session("kid", { archived: true, child: child("old") }),
    ]),
    workspace("/b", [session("nap")]),
  ];
  expect(rows(listing, "archived", closed("old"))).toEqual([["a", ["p", "new", "old+"]]]);
  expect(rows(listing, "archived")).toEqual([["a", ["p", "new", "old-", ".kid"]]]);
  expect(rows([listing[1]], "archived")).toEqual([]);
  expect(emptyText("archived")).toBe("No Archived Sessions");
});

it("collapses the whole workspace independently in Workspaces and Archived", () => {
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
  const group = (section: Section) => sidebarGroups(listing, section, collapsed, none)[0];
  expect(group("workspaces")).toMatchObject({ collapsed: true, toggles: true, rows: [] });
  expect(group("archived").collapsed).toBe(false);
  expect(group("archived").rows.map(row)).toEqual(["old"]);
  collapsed = toggleCollapsed(collapsed, "archived", "/a");
  collapsed = toggleCollapsed(collapsed, "workspaces", "/a");
  expect(group("workspaces").rows.map(row)).toEqual([
    "pin",
    "p-",
    ".idle child",
    ".waiting",
    ".running",
    "unread",
    "idle",
  ]);
  expect(group("workspaces").collapsed).toBe(false);
  expect(group("archived")).toMatchObject({ collapsed: true, toggles: true, rows: [] });
});

it("gives a row the first status of waiting, running, unread, background, and idle, or archived", () => {
  const mark = (fields: Partial<ListedSession>) => sessionStatus(session("s", fields));
  expect(mark({ state: "requires_action", unread: 4 })).toBe("waiting");
  expect(mark({ state: "running", unread: 4 })).toBe("running");
  expect(mark({ state: "background", unread: 4 })).toBe("unread");
  expect(mark({ state: "idle", unread: 4 })).toBe("unread");
  expect(mark({ state: "parked", unread: 4 })).toBe("unread");
  expect(mark({ state: "background" })).toBe("background");
  expect(mark({ state: "idle" })).toBe("idle");
  expect(mark({ state: "parked" })).toBe("idle");
  expect(mark({ archived: true, state: "requires_action" })).toBe("archived");
  expect(mark({ archived: true, state: "running", unread: 4 })).toBe("unread");
  expect(mark({ archived: true, state: "background" })).toBe("archived");
});

it("bolds only pinned titles and shimmers only running ones", () => {
  const emphasis = (fields: Partial<ListedSession>) => titleEmphasis(session("s", fields));
  for (const fields of [
    { state: "requires_action" },
    { state: "idle", unread: 4 },
    { archived: true, state: "parked", unread: 4 },
    { state: "background" },
    { state: "parked" },
    { archived: true, state: "running" },
  ] as const) {
    expect(emphasis(fields)).toEqual({ bold: false, shimmer: false });
    expect(emphasis({ ...fields, pinned: true })).toEqual({ bold: true, shimmer: false });
  }
  expect(emphasis({ state: "running", unread: 4 })).toEqual({ bold: false, shimmer: true });
  expect(emphasis({ pinned: true, state: "running", unread: 4 })).toEqual({ bold: true, shimmer: true });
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
  expect(
    headerMenu([workspace("/a", [{ ...root, paused: true, pinned: true }])], "root")?.items.map((i) => i.action),
  ).toEqual(["rename", "archive", "delete"]);
  expect(headerMenu([workspace("/a", [root])], "missing")).toBeUndefined();
  expect(menu("kid", root, { ...kid, paused: true })).toContain("resume");
  expect(menu("kid", root, { ...archived, paused: true })).not.toContain("resume");
  expect(menu("root", root, archived)).toContain("delete");
  expect(family(leaf)).toContain("archive");
  const pending = { model: "m", effort: "low" };
  expect(menu("root", { ...root, pending })).toContain("archive (disabled)");
  expect(family({ ...leaf, state: "background", pending })).toContain("archive (disabled)");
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
