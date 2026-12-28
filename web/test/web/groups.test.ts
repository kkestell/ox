import { expect, test } from "bun:test";
import type { SessionId, SessionSummary } from "../../src/web/session";
import {
  type Draft,
  draftTitle,
  type Group,
  groups,
  placeName,
  type Section,
  sessionTitle,
  shownGroups,
  type ShownSession,
  shownSessions,
} from "../../src/web/groups";

const session = (
  id: string,
  origin: string,
  updatedAt: number,
): SessionSummary => ({
  id,
  agent: "test",
  origin,
  cwd: origin,
  title: null,
  updatedAt,
  phase: "stored",
  failure: null,
  parent: null,
  label: null,
  archived: false,
  mode: "manual",
  asking: false,
  unread: null,
  processStarts: [],
  jobs: [],
  paused: false,
  settings: [],
  pending: {},
  refused: null,
});

const draft = (cwd: string, text = ""): Draft => ({
  id: `d:${cwd}`,
  cwd,
  agent: "test",
  picks: {},
  images: [],
  text,
  mode: "manual",
  pending: false,
});

const workspace = (path: string, name: string | null = null) => ({
  path,
  name,
});

test("each workspace lists its drafts and sessions newest first, by the name the user gave it or its folder's", () => {
  const shown = groups(
    [workspace("/work/zeta"), workspace("/work/empty", "Beta")],
    [
      session("old", "/work/zeta", 1),
      session("new", "/work/zeta", 5),
      session("oldest", "/work/zeta", 0),
    ],
    [draft("/work/zeta", "First"), draft("/work/zeta", "Second")],
  );
  expect(
    shown.map(({ name, sessions, drafts }) => ({
      name,
      sessions: sessions.map(({ session }) => session.id),
      drafts: drafts.map(({ text }) => text),
    })),
  ).toEqual([
    { name: "Beta", sessions: [], drafts: [] },
    {
      name: "zeta",
      sessions: ["new", "old", "oldest"],
      drafts: ["Second", "First"],
    },
  ]);
});

test("workspaces that share a name show their paths, and the root has one", () => {
  const listed = [
    workspace("/a/app"),
    workspace("/b/application", "app"),
    workspace("/"),
  ];
  const shown = groups(listed, [], []);
  expect(shown.map((group) => group.name)).toEqual([
    "/",
    "/a/app",
    "/b/application",
  ]);
});

test("a draft takes its first line as its title", () => {
  expect(draftTitle(draft("/w"))).toBe("New Session");
  expect(draftTitle(draft("/w", "  \n Fix it \nmore"))).toBe("Fix it");
});

/** A family of sessions in one workspace, each by its ID and what sets it apart. */
function family(sessions: Record<string, Partial<SessionSummary>>) {
  const listed = Object.entries(sessions).map(([id, more], at) => ({
    ...session(id, "/work/a", at),
    ...more,
  }));
  return groups([workspace("/work/a")], listed, []);
}

/** The rows a section shows, each indented beneath its parent. */
function rows(
  shown: Group[],
  section: Section,
  open: readonly SessionId[] = [],
) {
  const list = (sessions: ShownSession[], indent = ""): string[] =>
    sessions.flatMap(({ session, parent, children }) => [
      `${indent}${session.id}${parent ? " >" : ""}`,
      ...list(children, `${indent}  `),
    ]);
  return shownGroups(shown, section).flatMap(({ sessions }) =>
    list(shownSessions(sessions, new Set(open))),
  );
}

test("a child stays beneath its parent, archived or not and wherever it runs", () => {
  const shown = family({
    // One that moved stays where it started.
    lead: { cwd: "/work/checkout" },
    old: { archived: true },
    solo: {},
    dropped: { parent: "lead", archived: true },
    kid: { parent: "lead", origin: "/elsewhere" },
    grandkid: { parent: "kid" },
    oldkid: { parent: "old", archived: true },
  });
  const open = ["lead", "kid", "old"];
  expect(rows(shown, "workspaces", open)).toEqual([
    "solo",
    "lead >",
    "  dropped",
    "  kid >",
    "    grandkid",
  ]);
  expect(rows(shown, "archived", open)).toEqual(["old >", "  oldkid"]);
  expect(sessionTitle({ title: "T", label: "Do: x" })).toBe("Do: x");
  expect(sessionTitle({ title: null, label: null })).toBe("Untitled Session");
});

test("a closed family still shows the children that need attention, with those between", () => {
  const shown = family({
    lead: {},
    quiet: { parent: "lead", phase: "ready" },
    between: { parent: "lead" },
    asks: { parent: "between", asking: true },
    seen: { parent: "lead", archived: true, unread: "u" },
    runs: { parent: "lead", phase: "running" },
  });
  expect(rows(shown, "workspaces")).toEqual([
    "lead >",
    "  between >",
    "    asks",
    "  seen",
    "  runs",
  ]);
});

test("Active shows the sessions that are not parked, with those above them", () => {
  const job = {
    id: 1,
    description: "Watch the log",
    command: "check",
    directory: "/work/app",
    schedule: "* * * * *",
    next: 0,
    running: null,
    last: null,
  };
  const shown = family({
    parked: {},
    serving: { processStarts: [1] },
    watching: { jobs: [job] },
    lead: {},
    open: { parent: "lead", phase: "ready" },
    done: { parent: "lead" },
    archived: { archived: true, jobs: [job] },
  });
  expect(rows(shown, "active", ["lead"])).toEqual([
    "lead >",
    "  open",
    "watching",
    "serving",
  ]);
  const parked = family({ parked: {} });
  expect(shownGroups(parked, "active")).toEqual([]);
  expect(shownGroups(parked, "archived")).toEqual([]);
  expect(shownGroups(parked, "workspaces")).toHaveLength(1);
});

test("a session's place is its family's workspace, and its folder if that is another", () => {
  const top = session("top", "/work/app", 1);
  const child = { ...session("child", "/work/app-fix", 2), parent: "top" };
  const listed = new Map([top, child].map((each) => [each.id, each]));
  const at = [workspace("/work/app")];
  expect(placeName(top, listed, at)).toBe("app");
  expect(placeName(child, listed, at)).toBe("app · app-fix");
  const named = [workspace("/work/app", "The App")];
  expect(placeName(child, listed, named)).toBe("The App · app-fix");
});
