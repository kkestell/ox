import { expect, test } from "bun:test";
import {
  type SessionEvent,
  type SessionSnapshot,
  type SessionSummary,
  type Snapshot,
} from "../../src/web/session";
import { entryOf, waitingRows } from "../../src/web/translate";
import { receive, type ServerState } from "../../src/web/state";
import type { Entry } from "../../src/web/entries";
import type { Message } from "../../src/shared/oxd";

const summary = (id: string): SessionSummary => ({
  id,
  agent: "claude",
  origin: "/work/a",
  cwd: "/work/a",
  title: null,
  updatedAt: 1,
  phase: "ready",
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

const snapshot: Snapshot = {
  type: "snapshot",
  agents: [{ id: "claude", name: "Claude Code" }],
  chosen: [],
  workspaces: [{ path: "/work/a", name: null }],
  sessions: [summary("s1"), summary("s2")],
  usage: [],
  pullRequests: null,
};

const watched: SessionSnapshot = {
  ...summary("s1"),
  entries: [],
  outputs: new Map(),
  approvals: [],
  waiting: [],
  processes: [],
};

/** The state after each message in turn, watching `watching`. */
function after(
  messages: (Snapshot | SessionEvent)[],
  watching: string | null = "s1",
): ServerState | null {
  return messages.reduce<ServerState | null>(
    (state, message) => receive(state, message, watching),
    null,
  );
}

test("events before the first snapshot change nothing", () => {
  expect(after([{ type: "workspaces", workspaces: [] }])).toBeNull();
});

test("a snapshot replaces the listing, keeping a watched session it still lists", () => {
  const state = after([
    snapshot,
    { type: "session.reset", session: watched },
    { ...snapshot, workspaces: [] },
  ]);
  expect(state?.workspaces).toEqual([]);
  expect([...(state?.sessions.keys() ?? [])]).toEqual(["s1", "s2"]);
  expect(state?.watched).toEqual(watched);
  const gone = receive(state, { ...snapshot, sessions: [] }, "s1");
  expect(gone?.watched).toBeNull();
});

test("usage replaces what the page knew of it", () => {
  const limits = [{ seconds: 3600, used: 5, resets: 0 }];
  const usage = [{ harness: "claude", models: "", limits }];
  const event: SessionEvent = { type: "usage", usage };
  expect(after([snapshot, event])?.usage).toEqual(usage);
  expect(after([snapshot, event, snapshot])?.usage).toEqual([]);
});

test("the pull requests replace what the page knew of them", () => {
  const pullRequests = { pulls: [], problems: ["GitHub can’t be reached."] };
  const event: SessionEvent = { type: "pullRequests", pullRequests };
  expect(after([snapshot, event])?.pullRequests).toEqual(pullRequests);
});

test("a repository replaces what the page knew of it, until it is gone", () => {
  const repository = (scan: number, paths: string[]) => ({
    type: "repository" as const,
    repository: {
      id: "/work/a/.git",
      base: "main",
      checkouts: paths.map((path) => ({
        path,
        head: "main",
        changed: false,
        unmerged: 0,
      })),
      scan,
    },
  });
  const [first, next] = [
    repository(1, ["/work/a"]),
    repository(2, ["/work/a", "/work/b"]),
  ];
  const known = (messages: SessionEvent[]) => [
    ...(after([snapshot, ...messages])?.repositories.values() ?? []),
  ];
  expect(known([first])).toEqual([first.repository]);
  expect(known([first, next])).toEqual([next.repository]);
  expect(known([first, next, repository(3, [])])).toEqual([]);
});

test("only the watched session's reset applies", () => {
  const reset: SessionEvent = { type: "session.reset", session: watched };
  expect(after([snapshot, reset], "s2")?.watched).toBeNull();
  expect(after([snapshot, reset], "s1")?.watched).toEqual(watched);
});

test("a reset continues the transcript it joins, and otherwise begins another", () => {
  const said = (id: number) =>
    ({ id, kind: "user", text: `${id}`, images: [] }) as const;
  const reset = (...ids: number[]): SessionEvent => ({
    type: "session.reset",
    session: { ...watched, entries: ids.map(said) },
  });
  const known = [snapshot, reset(3, 4), snapshot];
  const shown = (event: SessionEvent) => {
    const state = after([...known, event]);
    return [state?.watched?.entries.map(({ id }) => id), state?.resets];
  };
  expect(shown(reset(4, 5))).toEqual([[3, 4, 5], 1]);
  expect(shown(reset(5, 6))).toEqual([[3, 4, 5, 6], 1]);
  // Some are missing between them, or it starts before what the page has.
  expect(shown(reset(6, 7))).toEqual([[6, 7], 2]);
  expect(shown(reset(2, 3))).toEqual([[2, 3], 2]);
});

test("a reset keeps the rows of what was seen waiting", () => {
  const said = { id: 0, kind: "user", text: "Go.", images: [] } as const;
  const reset = (entry: Entry): SessionEvent => ({
    type: "session.reset",
    session: { ...watched, entries: [entry] },
  });
  const seen = { ...said, prompt: 7 };
  const state = after([snapshot, reset(seen), snapshot, reset(said)]);
  expect(state?.watched?.entries).toEqual([seen]);
});

test("only a session's first reset counts as a new transcript", () => {
  const reset: SessionEvent = { type: "session.reset", session: watched };
  const append: SessionEvent = {
    type: "transcript",
    session: "s1",
    change: {
      type: "set",
      entry: { id: 0, kind: "user", text: "hi", images: [] },
    },
  };
  expect(after([snapshot])?.resets).toBe(0);
  expect(after([snapshot, reset, append])?.resets).toBe(1);
  expect(after([snapshot, reset, append, reset])?.resets).toBe(1);
  expect(after([snapshot, reset, snapshot])?.resets).toBe(1);
  expect(after([snapshot, reset], "s2")?.resets).toBe(0);
});

test("summaries and transcript changes reach the watched session", () => {
  const state = after([
    snapshot,
    { type: "session.reset", session: watched },
    { type: "session", session: { ...summary("s1"), phase: "running" } },
    {
      type: "transcript",
      session: "s1",
      change: {
        type: "set",
        entry: { id: 0, kind: "user", text: "hi", images: [] },
      },
    },
    {
      type: "transcript",
      session: "s2",
      change: {
        type: "set",
        entry: { id: 0, kind: "user", text: "no", images: [] },
      },
    },
  ]);
  expect(state?.sessions.get("s1")?.phase).toBe("running");
  expect(state?.watched).toMatchObject({
    phase: "running",
    entries: [{ id: 0, kind: "user", text: "hi", images: [] }],
  });
});

test("earlier entries go before those of the watched session, in the same history", () => {
  const said = (id: number) =>
    ({ id, kind: "user", text: `${id}`, images: [] }) as const;
  const did = (directory: string) => ({ type: "moved", directory }) as const;
  const session: SessionSnapshot = {
    ...watched,
    entries: [said(2)],
    outputs: new Map([["2:a", did("/b")]]),
  };
  const earlier = (id: string): SessionEvent => ({
    type: "session.earlier",
    session: id,
    entries: [said(0), said(1)],
    outputs: new Map([["1:a", did("/a")]]),
  });
  const open = after([snapshot, { type: "session.reset", session }]);
  expect(receive(open, earlier("s2"), "s1")).toBe(open);
  const state = receive(open, earlier("s1"), "s1");
  expect(state?.watched?.entries).toEqual([said(0), said(1), said(2)]);
  expect([...(state?.watched?.outputs.keys() ?? [])]).toEqual(["1:a", "2:a"]);
  expect(state?.resets).toBe(1);
});

test("only the watched session's processes reach it", () => {
  const row = {
    processId: "p1",
    command: "sleep 30",
    description: "Sleep",
    startedAt: "2026-01-01T00:00:00.000Z",
    state: "background",
  } as const;
  const state = after([
    snapshot,
    { type: "session.reset", session: watched },
    { type: "session.processes", session: "s2", processes: [row] },
  ]);
  expect(state?.watched?.processes).toEqual([]);
  expect(
    receive(
      state,
      { type: "session.processes", session: "s1", processes: [row] },
      "s1",
    )?.watched?.processes,
  ).toEqual([row]);
});

test("an event that changes nothing keeps the state's identity", () => {
  const state = after([snapshot, { type: "session.reset", session: watched }]);
  const same = receive(
    state,
    {
      type: "transcript",
      session: "s1",
      change: { type: "append", id: 9, text: "x" },
    },
    "s1",
  );
  expect(same).toBe(state);
});

test("what waits shows as the transcript rows it becomes, but for queued prompts", () => {
  const command = {
    from: {
      Command: {
        work: 1,
        description: "Build",
        exit: { code: 0 },
        stopped: false,
      },
    },
    text: "done",
    images: [],
  };
  const notice = { from: "Ox", text: "Restarted", images: [] } as const;
  const steer = { ...notice, from: "User" } as const;
  const received = { ...notice, from: { Session: "child" } };
  const rows = waitingRows(
    [
      { id: 10, queued: false, message: command },
      { id: 11, queued: false, message: steer },
      { id: 12, queued: false, message: received },
      { id: 13, queued: true, message: steer },
      { id: 14, queued: false, message: notice },
    ],
    5,
  );
  const row = (position: number, message: Message, prompt: number) =>
    entryOf({ position, work: 1, item: { Message: message }, prompt });
  expect(rows).toEqual([
    row(5, command, 10),
    row(6, steer, 11),
    row(7, received, 12),
    row(8, notice, 14),
  ]);
});

test("taking one of two identical notices replaces only its own waiting row immediately", () => {
  const message = { from: "Ox", text: "Restarted", images: [] } as const;
  const waiting = [10, 11].map((id) => ({ id, queued: false, message }));
  const item = { Message: message };
  const entry = entryOf({ position: 0, work: 1, item, prompt: 10 });
  const state = after([
    snapshot,
    { type: "session.reset", session: { ...watched, waiting } },
    { type: "transcript", session: "s1", change: { type: "set", entry } },
  ]);
  expect(state?.watched?.entries).toEqual([entry]);
  expect(state?.watched?.waiting).toEqual(waiting.slice(1));
});
