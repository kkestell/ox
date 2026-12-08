// Mirrors OxKit's SidebarTests.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeSessions,
  archivedGroup,
  draftLabel,
  groupLists,
  listRows,
  neighbors,
  selectedRow,
  sessionGroups,
  sessionMark,
  sessionRow,
  sessionStatus,
  shortAge,
  shownGroups,
  workspaceGroup,
} from "./src/sidebarModel.ts";

const session = (id, state = "idle", { workspace = "w", parent, pinned = false, archived = false } = {}) => ({
  id,
  workspace,
  parentId: parent,
  state,
  pinned,
  archived,
});

// tree lays sessions out as "id(children)" strings.
const tree = (nodes) =>
  nodes.map((n) => (n.children.length ? `${n.session.id}(${tree(n.children).join(" ")})` : n.session.id));

// ids lays each workspace's sessions out as trees.
const ids = (entries) => entries.map((e) => tree(e.sessions));

// listing lists sessions in two workspaces, w and v, in the order given.
const listing = (sessions) =>
  [
    { id: "w", path: "/w" },
    { id: "v", path: "/v" },
  ].map((workspace) => ({ workspace, sessions: sessions.filter((s) => s.workspace === workspace.id) }));

const draft = (id, workspaceId) => ({ id, workspaceId });

test("workspaces list pinned sessions first, then newest first, with children oldest first", () => {
  const groups = sessionGroups(
    listing([
      session("a"),
      session("p1", "idle", { pinned: true }),
      session("b"),
      session("a1", "idle", { parent: "a" }),
      session("a2", "idle", { parent: "a", archived: true }),
      session("a1x", "idle", { parent: "a1" }),
      session("p2", "idle", { pinned: true }),
      session("old", "idle", { archived: true }),
      session("old1", "idle", { parent: "old", archived: true }),
      session("gone", "idle", { archived: true }),
    ]),
  );
  assert.deepEqual(
    groups.workspaces.map((w) => w.workspace.id),
    ["v", "w"],
  );
  assert.deepEqual(ids(groups.workspaces), [[], ["p2", "p1", "b", "a(a1(a1x) a2)"]]);
  assert.deepEqual(ids(groups.archived), [["gone", "old(old1)"]]);
  assert.deepEqual(
    groups.archived.map((w) => w.workspace.id),
    ["w"],
  );
});

test("Active lists every session not parked and every pinned one", () => {
  const groups = sessionGroups(
    listing([
      session("idle"),
      session("run", "running"),
      session("child", "running", { parent: "idle" }),
      session("wait", "requires_action", { pinned: true }),
      session("old", "running", { archived: true }),
      session("parked", "parked", { workspace: "v" }),
      session("bg", "background", { workspace: "v" }),
      session("nap", "parked", { pinned: true }),
      session("nap1", "parked", { parent: "nap" }),
    ]),
  );
  assert.deepEqual(ids(groups.workspaces), [
    ["bg", "parked"],
    ["nap(nap1)", "wait", "run", "idle(child)"],
  ]);
  assert.deepEqual(
    groups.workspaces.map((w) => tree(activeSessions(w.sessions))),
    [["bg"], ["nap", "wait", "run", "idle(child)"]],
  );
});

test("Active lists parked sessions with a session beneath them not parked", () => {
  const groups = sessionGroups(
    listing([
      session("p", "parked"),
      session("p1", "running", { parent: "p" }),
      session("g", "parked"),
      session("g1", "parked", { parent: "g" }),
      session("g2", "requires_action", { parent: "g1" }),
      session("all", "parked"),
      session("all1", "parked", { parent: "all" }),
      session("all2", "parked", { parent: "all1" }),
    ]),
  );
  assert.deepEqual(tree(activeSessions(groups.workspaces[1].sessions)), ["g(g1(g2))", "p(p1)"]);
});

test("Active leaves out parked and archived children", () => {
  const groups = sessionGroups(
    listing([
      session("top", "running"),
      session("idle", "idle", { parent: "top" }),
      session("parked", "parked", { parent: "top" }),
      session("archived", "parked", { parent: "top", archived: true }),
      session("quiet"),
      session("quiet1", "parked", { parent: "quiet" }),
      session("done"),
      session("done1", "idle", { parent: "done" }),
    ]),
  );
  assert.deepEqual(tree(activeSessions(groups.workspaces[1].sessions)), ["done(done1)", "quiet", "top(idle)"]);
});

test("sessions follow oxd's order, not their creation time", () => {
  // A session appended after the others is the newest, as session/created
  // appends it.
  assert.deepEqual(ids(sessionGroups(listing([session("a"), session("b"), session("z")])).workspaces), [
    [],
    ["z", "b", "a"],
  ]);
});

test("every workspace lists by name, as Finder orders names", () => {
  const groups = sessionGroups(
    ["/src/w", "/src/Beta", "/src/alpha", "/src/a10", "/src/a9"].map((path) => ({
      workspace: { id: path.slice(5), path },
      sessions: [],
    })),
  );
  assert.deepEqual(
    groups.workspaces.map((w) => w.workspace.id),
    ["a9", "a10", "alpha", "Beta", "w"],
  );
});

test("workspaces with the same name list by path", () => {
  const groups = sessionGroups([
    { workspace: { id: "2", path: "/z/app" }, sessions: [] },
    { workspace: { id: "1", path: "/a/app/" }, sessions: [] },
  ]);
  assert.deepEqual(
    groups.workspaces.map((w) => w.workspace.id),
    ["1", "2"],
  );
});

test("the order lists the shown section's rows and skips closed workspaces", () => {
  const groups = sessionGroups(
    listing([
      session("idle"),
      session("run", "running"),
      session("old", "parked", { archived: true }),
      session("nap", "parked"),
      session("nap1", "parked", { parent: "nap" }),
      session("v1", "idle", { workspace: "v" }),
    ]),
  );
  const open = new Set([sessionRow(workspaceGroup("w"), "nap").key]);
  const order = (section, collapsed = []) =>
    groupLists(groups, section, new Set(collapsed), open)
      .flatMap(listRows)
      .map((r) => `${r.group}:${r.item.id}`);
  const v = ["workspace:v:v1"];
  const w = ["workspace:w:nap", "workspace:w:nap1", "workspace:w:run", "workspace:w:idle"];
  const archived = ["archived:w:old"];
  assert.deepEqual(order("workspaces"), [...v, ...w]);
  assert.deepEqual(order("active"), [...v, "workspace:w:run", "workspace:w:idle"]);
  assert.deepEqual(order("archived"), archived);
  assert.deepEqual(order("workspaces", [workspaceGroup("w")]), v, "a closed workspace lists no sessions");
  assert.deepEqual(order("active", [workspaceGroup("w")]), v, "Active closes the workspaces Workspaces closes");
  assert.deepEqual(order("archived", [workspaceGroup("w")]), archived, "Archived opens and closes apart");
  assert.deepEqual(order("archived", [archivedGroup("w")]), []);
});

test("Active leaves out workspaces with nothing to list", () => {
  const sessions = listing([session("nap", "parked"), session("run", "running", { workspace: "v" })]);
  const shown = (drafts, section) => shownGroups(sessionGroups(sessions, drafts), section).map((g) => g.workspace.id);
  assert.deepEqual(shown([], "workspaces"), ["v", "w"]);
  assert.deepEqual(shown([], "active"), ["v"]);
  assert.deepEqual(shown([draft("d", "w")], "active"), ["v", "w"], "a draft keeps its workspace shown");
});

test("drafts lead their workspace, newest first, in Workspaces and Active", () => {
  const groups = sessionGroups(
    listing([
      session("p", "idle", { pinned: true }),
      session("nap", "parked"),
      session("old", "idle", { archived: true }),
    ]),
    [draft("d1", "w"), draft("d2", "v"), draft("d3", "w")],
  );
  assert.deepEqual(
    groups.workspaces.map((w) => w.drafts),
    [["d2"], ["d3", "d1"]],
  );
  assert.deepEqual(
    groups.archived.map((w) => w.drafts),
    [[]],
  );
  const order = (section, collapsed = []) =>
    groupLists(groups, section, new Set(collapsed))
      .flatMap(listRows)
      .map((r) => `${r.item.kind}:${r.item.id}`);
  assert.deepEqual(order("workspaces"), ["draft:d2", "draft:d3", "draft:d1", "session:p", "session:nap"]);
  assert.deepEqual(order("active"), ["draft:d2", "draft:d3", "draft:d1", "session:p"]);
  assert.deepEqual(order("archived"), ["session:old"]);
  assert.deepEqual(order("workspaces", [workspaceGroup("w")]), ["draft:d2"], "a closed workspace hides its drafts");
});

test("families are closed until opened", () => {
  const groups = sessionGroups(
    listing([
      session("p"),
      session("c", "idle", { parent: "p" }),
      session("old", "idle", { archived: true }),
      session("old1", "idle", { parent: "old", archived: true }),
    ]),
  );
  const order = (section, open = []) =>
    groupLists(groups, section, new Set(), new Set(open))
      .flatMap(listRows)
      .map((r) => r.item.id);
  const p = sessionRow(workspaceGroup("w"), "p").key;
  const old = sessionRow(archivedGroup("w"), "old").key;
  assert.deepEqual(order("workspaces"), ["p"]);
  assert.deepEqual(order("workspaces", [p]), ["p", "c"]);
  assert.deepEqual(order("archived"), ["old"]);
  assert.deepEqual(order("archived", [old]), ["old", "old1"]);
  const entries = groupLists(groups, "workspaces", new Set(), new Set([p]))[1].entries;
  assert.deepEqual(
    entries.map((e) => e.hasChildren),
    [true, false],
  );
  assert.deepEqual(
    entries.map((e) => e.depth),
    [0, 1],
  );
});

test("a closed family shows the path to each session waiting on the user", () => {
  const groups = sessionGroups(
    listing([
      session("p"),
      session("c", "idle", { parent: "p" }),
      session("sibling", "idle", { parent: "p" }),
      session("g", "requires_action", { parent: "c" }),
      session("g2", "idle", { parent: "c" }),
      session("q"),
      session("asks", "requires_action", { parent: "q", archived: true }),
    ]),
  );
  const order = (open = []) =>
    groupLists(groups, "workspaces", new Set(), new Set(open))
      .flatMap(listRows)
      .map((r) => r.item.id);
  const p = sessionRow(workspaceGroup("w"), "p").key;
  const c = sessionRow(workspaceGroup("w"), "c").key;
  assert.deepEqual(order(), ["q", "p", "c", "g"], "an archived session does not wait on the user");
  assert.deepEqual(order([p]), ["q", "p", "c", "g", "sibling"]);
  assert.deepEqual(order([p, c]), ["q", "p", "c", "g", "g2", "sibling"]);
});

test("the selected row is the matching item if visible in the current section", () => {
  const groups = sessionGroups(
    listing([
      session("p"),
      session("c", "idle", { parent: "p", archived: true }),
      session("old", "idle", { archived: true }),
    ]),
  );
  const p = sessionRow(workspaceGroup("w"), "p");
  const c = sessionRow(workspaceGroup("w"), "c");
  const rows = groupLists(groups, "workspaces", new Set(), new Set([p.key])).flatMap(listRows);
  assert.equal(selectedRow(rows, c.item)?.key, c.key);
  assert.equal(selectedRow(rows, { kind: "session", id: "old" }), undefined);
  assert.equal(selectedRow(rows, undefined), undefined);
  const closed = groupLists(groups, "workspaces", new Set(), new Set()).flatMap(listRows);
  assert.equal(selectedRow(closed, c.item), undefined);
  const active = groupLists(groups, "active", new Set()).flatMap(listRows);
  assert.equal(selectedRow(active, p.item)?.key, p.key);
});

test("neighbors are the rows beside the selected one, or the ends when it is not shown", () => {
  const rows = groupLists(
    sessionGroups(listing([session("a"), session("b"), session("c")])),
    "workspaces",
    new Set(),
  ).flatMap(listRows);
  const ids = ({ previous, next }) => [previous?.item.id, next?.item.id];
  assert.deepEqual(ids(neighbors(rows, rows[1])), ["c", "a"]);
  assert.deepEqual(ids(neighbors(rows, rows[0])), [undefined, "b"]);
  assert.deepEqual(ids(neighbors(rows, undefined)), ["a", "c"]);
  assert.deepEqual(ids(neighbors([], undefined)), [undefined, undefined]);
});

test("a session's mark puts waiting and running ahead of unread", () => {
  const mark = (state, unread = false, archived = false) => sessionMark({ state, archived }, unread);
  assert.equal(mark("requires_action", true), "waiting");
  assert.equal(mark("running", true), "running");
  assert.equal(mark("background", true), "unread");
  assert.equal(mark("background"), "background");
  assert.equal(mark("idle", true), "unread");
  assert.equal(mark("idle"), "age");
  assert.equal(mark("parked"), "age");
  assert.equal(mark("requires_action", false, true), "age", "an archived session shows no state");
  assert.equal(mark("running", true, true), "unread");
});

test("a session's status reads its state, then unread and pinned", () => {
  assert.equal(
    sessionStatus({ state: "requires_action", archived: false, pinned: true }, true),
    "Waiting on you, Unread, Pinned",
  );
  assert.equal(sessionStatus({ state: "parked", archived: false, pinned: false }, false), "Idle");
  assert.equal(sessionStatus({ state: "running", archived: true, pinned: false }, false), "Archived");
});

test("shortAge shows the largest whole unit", () => {
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const age = (ms) => shortAge(0, ms);
  assert.equal(age(59_000), "now");
  assert.equal(age(2 * minute), "2m");
  assert.equal(age(hour - 1000), "59m");
  assert.equal(age(4 * hour + 30 * minute), "4h");
  assert.equal(age(2 * day + 23 * hour), "2d");
  assert.equal(age(15 * day), "2w");
  assert.equal(age(800 * day), "2y");
});

test("a draft's label is its prompt's first line with text", () => {
  assert.equal(draftLabel("\n  first line  \nsecond"), "first line");
  assert.equal(draftLabel("  \n "), "New Session");
});
