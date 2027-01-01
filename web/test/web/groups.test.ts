import { expect, test } from "bun:test";
import type { SessionSummary } from "../../src/web/session";
import {
  type Draft,
  draftTitle,
  familyWorks,
  type Group,
  groups,
  parentArchived,
  placeName,
  type Section,
  type SessionNode,
  sessionTitle,
  shownGroups,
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
  processes: [],
  jobs: [],
  paused: false,
  settings: [],
  pending: {},
  refused: null,
  context: null,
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
function rows(shown: Group[], section: Section) {
  const list = (nodes: readonly SessionNode[], indent = ""): string[] =>
    nodes.flatMap(({ session, children }) => [
      `${indent}${session.id}`,
      ...list(children, `${indent}  `),
    ]);
  return shownGroups(shown, section).flatMap(({ sessions }) => list(sessions));
}

test("a child shows beneath its parent wherever it runs, unless archived apart from it", () => {
  const shown = family({
    // One that moved stays where it started.
    lead: { cwd: "/work/checkout" },
    old: { archived: true },
    solo: {},
    dropped: { parent: "lead", archived: true },
    seen: { parent: "lead", archived: true, unread: "u" },
    kid: { parent: "lead", origin: "/elsewhere" },
    grandkid: { parent: "kid" },
    oldkid: { parent: "old", archived: true },
  });
  expect(rows(shown, "workspaces")).toEqual([
    "solo",
    "lead",
    "  seen",
    "  kid",
    "    grandkid",
  ]);
  expect(rows(shown, "archived")).toEqual(["old", "  oldkid"]);
  expect(sessionTitle({ title: "T", label: "Do: x" })).toBe("Do: x");
  expect(sessionTitle({ title: null, label: null })).toBe("Untitled Session");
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
  expect(rows(shown, "active")).toEqual([
    "lead",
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

test("a family works while its eldest or a child does, and a child is held by an archived parent", () => {
  const top = session("top", "/work", 1);
  const child = { ...session("child", "/work", 2), parent: "top" };
  const listed = (...sessions: SessionSummary[]) =>
    new Map(sessions.map((each) => [each.id, each]));
  const other = { ...session("other", "/work", 3), phase: "running" } as const;
  expect(familyWorks(listed(top, child, other), "top")).toBeFalse();
  for (const change of [{ phase: "opening" }, { asking: true }] as const) {
    const busy = listed(top, { ...child, ...change }, other);
    expect(familyWorks(busy, "top")).toBeTrue();
    expect(familyWorks(busy, "child")).toBeTrue();
  }
  expect(familyWorks(listed({ ...top, phase: "running" }), "top")).toBeTrue();

  expect(parentArchived(listed(top, child), "child")).toBeFalse();
  const archived = listed({ ...top, archived: true }, child);
  expect(parentArchived(archived, "child")).toBeTrue();
  expect(parentArchived(archived, "top")).toBeFalse();
});
