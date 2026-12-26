import { expect, test } from "bun:test";
import type { SessionSummary } from "../../src/web/session";
import {
  type Draft,
  draftTitle,
  groups,
  placeName,
  type SessionNode,
  sessionTitle,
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
  customized: false,
  pending: false,
});

test("sessions group by workspace, newest first, with workspaces and other folders by name", () => {
  const shown = groups(
    ["/work/zeta", "/work/empty"],
    [
      session("old", "/work/zeta", 1),
      session("new", "/work/zeta", 5),
      session("oldest", "/work/zeta", 0),
      session("elsewhere", "/tmp/alpha", 2),
    ],
    [draft("/work/zeta")],
  );
  expect(
    shown.map(({ name, sessions, drafts }) => ({
      name,
      sessions: sessions.map(({ session }) => session.id),
      drafts: drafts.length,
    })),
  ).toEqual([
    { name: "alpha", sessions: ["elsewhere"], drafts: 0 },
    { name: "empty", sessions: [], drafts: 0 },
    { name: "zeta", sessions: ["new", "old", "oldest"], drafts: 1 },
  ]);
});

test("folders that share a name show their paths, and the root has one", () => {
  const shown = groups(["/a/app", "/b/app", "/"], [], []);
  expect(shown.map((group) => group.name)).toEqual(["/", "/a/app", "/b/app"]);
});

test("a draft takes its first line as its title", () => {
  expect(draftTitle(draft("/w"))).toBe("New Session");
  expect(draftTitle(draft("/w", "  \n Fix it \nmore"))).toBe("Fix it");
});

test("a child lists beneath its parent, and archived sessions apart, each family together", () => {
  const summary = (
    id: string,
    updatedAt: number,
    more: Partial<SessionSummary> = {},
  ): SessionSummary => ({ ...session(id, "/work/a", updatedAt), ...more });
  const shown = groups(
    ["/work/a"],
    [
      // One that moved stays where it started.
      summary("lead", 1, { cwd: "/work/checkout" }),
      // A child lists in its parent's group, wherever it runs.
      summary("kid", 9, {
        parent: "lead",
        origin: "/elsewhere",
        label: "Do: x",
      }),
      summary("grandkid", 3, { parent: "kid" }),
      summary("solo", 5),
      summary("old", 0, { archived: true }),
      summary("oldkid", 0, { parent: "old", archived: true }),
      // Archived alone, it heads its own archived family.
      summary("dropped", 2, { parent: "lead", archived: true }),
      // A parent not listed leaves its child a family of its own.
      summary("orphan", 4, { parent: "gone" }),
    ],
    [],
  );
  const rows = (list: SessionNode[], depth = 0): string[] =>
    list.flatMap(({ session, children }) => [
      `${"  ".repeat(depth)}${session.id}`,
      ...rows(children, depth + 1),
    ]);
  expect(shown).toHaveLength(1);
  expect(rows(shown[0]?.sessions ?? [])).toEqual([
    "solo",
    "orphan",
    "lead",
    "  kid",
    "    grandkid",
  ]);
  expect(rows(shown[0]?.archived ?? [])).toEqual([
    "dropped",
    "old",
    "  oldkid",
  ]);
  expect(sessionTitle({ title: "T", label: "Do: x" })).toBe("Do: x");
  expect(sessionTitle({ title: null, label: null })).toBe("Untitled Session");
});

test("a session's place is its family's workspace, and its folder if that is another", () => {
  const top = session("top", "/work/app", 1);
  const child = { ...session("child", "/work/app-fix", 2), parent: "top" };
  const listed = new Map([top, child].map((each) => [each.id, each]));
  expect(placeName(top, listed)).toBe("app");
  expect(placeName(child, listed)).toBe("app · app-fix");
});
