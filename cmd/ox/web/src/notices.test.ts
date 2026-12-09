import { describe, expect, it } from "vitest";
import { createNotices, type Notice } from "./notices.ts";
import type { ListedSession, Notification } from "./protocol.ts";
import { createStore } from "./store.ts";

const session = (id: string, label: string): ListedSession => ({
  session_id: id,
  label,
  harness: "pi",
  created_at: "",
  directory: "/src/a",
  state: "running",
});

const unread = (id: string, at: number): Notification => ({
  method: "session/unread",
  params: { session_id: id, unread: at },
});
const read = (id: string): Notification => ({ method: "session/read", params: { session_id: id } });
const waiting = (id: string): Notification[] => [
  { method: "session/update", params: { session_id: id, type: "state", state: "requires_action" } },
  { method: "session/update", params: { session_id: id, type: "approval", request_id: "r1", request: {} } },
];
const running = (id: string): Notification => ({
  method: "session/update",
  params: { session_id: id, type: "state", state: "running" },
});

// setup gives a store listing sessions s and t, and notices that record
// what they show and withdraw, wired to the store as main.tsx wires them.
function setup() {
  const store = createStore();
  store.setListing([
    {
      workspace_id: "a",
      path: "/src/a",
      created_at: "",
      sessions: [session("s", "Fix the parser"), session("t", "Tidy the docs")],
    },
  ]);
  const events: string[] = [];
  const notices = createNotices((notice: Notice) => {
    const name = `${notice.kind}:${notice.session_id} ${notice.title} / ${notice.body}`;
    events.push(`show ${name}`);
    return () => events.push(`withdraw ${name}`);
  });
  store.subscribe(() => notices.changed(store.get()));
  const receive = (batch: Notification[], attention: "focused" | "visible" | "hidden" = "hidden") => {
    store.apply(batch);
    notices.received(batch, store.get(), attention);
  };
  return { store, events, receive };
}

describe("notices", () => {
  it("shows a turn and an approval announced while the page is hidden", () => {
    const { events, receive } = setup();
    receive([unread("s", 3), ...waiting("t")]);
    expect(events).toEqual([
      "show turn:s Fix the parser / Turn ended",
      "show approval:t Tidy the docs / Waiting for approval",
    ]);
  });

  it("shows nothing while the page is visible or focused", () => {
    for (const attention of ["visible", "focused"] as const) {
      const { events, receive } = setup();
      receive([unread("s", 3), ...waiting("t")], attention);
      expect(events).toEqual([]);
    }
  });

  it("replaces a session's turn notice with its next turn", () => {
    const { events, receive } = setup();
    receive([unread("s", 3)]);
    receive([unread("s", 5)]);
    expect(events).toEqual([
      "show turn:s Fix the parser / Turn ended",
      "withdraw turn:s Fix the parser / Turn ended",
      "show turn:s Fix the parser / Turn ended",
    ]);
  });

  it("shows nothing for a session not listed or a turn read in the same batch", () => {
    const { events, receive } = setup();
    receive([unread("x", 3), unread("s", 3), read("s")]);
    expect(events).toEqual([]);
  });

  it("withdraws each notice once the state no longer calls for it", () => {
    const { store, events, receive } = setup();
    receive([unread("s", 3), ...waiting("s")]);
    events.length = 0;
    receive([read("s")]);
    expect(events).toEqual(["withdraw turn:s Fix the parser / Turn ended"]);

    events.length = 0;
    receive([running("s")]);
    expect(events).toEqual(["withdraw approval:s Fix the parser / Waiting for approval"]);

    events.length = 0;
    receive([unread("t", 2), ...waiting("t")]);
    receive([{ method: "session/destroyed", params: { session_id: "t" } }]);
    expect(events.filter((e) => e.startsWith("withdraw"))).toEqual([
      "withdraw turn:t Tidy the docs / Turn ended",
      "withdraw approval:t Tidy the docs / Waiting for approval",
    ]);

    receive([unread("s", 4)]);
    events.length = 0;
    store.setListing([
      { workspace_id: "a", path: "/src/a", created_at: "", sessions: [session("s", "Fix the parser")] },
    ]);
    expect(events).toEqual(["withdraw turn:s Fix the parser / Turn ended"]);
  });
});
