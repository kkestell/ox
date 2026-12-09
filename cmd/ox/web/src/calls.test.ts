// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connected, interruptSession, listingChanged, markRead, routeChanged, sendPrompt } from "./calls.ts";
import { Disconnected, type Rpc } from "./connection.ts";
import { select, subscribeRoute } from "./navigation.ts";
import type { Catalog, Methods, Workspace } from "./protocol.ts";
import { composer, store } from "./store.ts";

const listing = (...ids: string[]): Workspace[] => [
  {
    workspace_id: "w",
    path: "/src/w",
    created_at: "",
    sessions: ids.map((id) => ({
      session_id: id,
      label: id,
      harness: "pi",
      created_at: "",
      directory: "/src/w",
      state: "idle",
      unread: 10,
    })),
  },
];
const catalog: Catalog = {
  harnesses: {},
  permission_modes: [],
  defaults: { harness: "pi", model: "m", effort: "low", permission_mode: "manual" },
  ox_tools: { server: "ox", names: [] },
};

// Every call except a read mark answers immediately. The test controls when
// each mark settles, independently of the session currently selected.
function recordingRpc() {
  const marks: Methods["session/mark_read"][0][] = [];
  const replies: { resolve: () => void; reject: () => void }[] = [];
  const operations: { method: string; params: unknown; resolve: () => void; reject: (error: Error) => void }[] = [];
  const rpc: Rpc = <M extends keyof Methods>(method: M, params: Methods[M][0]) => {
    switch (method) {
      case "workspace/list":
        return Promise.resolve({ workspaces: listing("a", "b") } as Methods[M][1]);
      case "harness/list":
        return Promise.resolve(catalog as Methods[M][1]);
      case "session/get":
        return Promise.resolve({ history: [], approvals: [], queued: [] } as Methods[M][1]);
      case "session/mark_read":
        marks.push(params as Methods["session/mark_read"][0]);
        return new Promise<Methods[M][1]>((resolve, reject) => {
          replies.push({ resolve: () => resolve({} as Methods[M][1]), reject: () => reject(new Error("refused")) });
        });
      case "session/send":
      case "session/interrupt":
        return new Promise<Methods[M][1]>((resolve, reject) => {
          operations.push({
            method,
            params,
            resolve: () => resolve((method === "session/send" ? { message_id: "m" } : {}) as Methods[M][1]),
            reject,
          });
        });
      default:
        throw new Error(`unexpected call: ${method}`);
    }
  };
  return { rpc, marks, replies, operations };
}

let recording: ReturnType<typeof recordingRpc>;
let unsubscribe: (() => void)[];

beforeEach(async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  unsubscribe = [subscribeRoute(routeChanged), store.subscribe(listingChanged)];
  recording = recordingRpc();
  connected(recording.rpc);
  await Promise.resolve();
});

afterEach(async () => {
  for (const stop of unsubscribe) stop();
  select(undefined);
  store.unload();
  store.hydrateComposers(new Map());
  for (const reply of recording.replies) reply.resolve();
  await Promise.resolve();
  vi.restoreAllMocks();
});

async function load(id: string) {
  select(id);
  await Promise.resolve();
  expect(store.get().load).toMatchObject({ id, status: "loaded" });
}

it("clears the route and transcript when another client deletes the selected session", async () => {
  await load("a");
  store.apply([{ method: "session/destroyed", params: { session_id: "b" } }]);
  expect(location.hash).toBe("#a");
  expect(store.get().load).toMatchObject({ id: "a", status: "loaded" });
  store.apply([{ method: "session/archived", params: { session_id: "a" } }]);
  expect(location.hash).toBe("#a");
  store.apply([{ method: "session/destroyed", params: { session_id: "a" } }]);
  expect(location.hash).toBe("");
  expect(store.get().load).toBeUndefined();
});

it("clears the selected session when reconnect's replacement listing loses it", async () => {
  await load("a");
  store.setListing(listing("b"));
  expect(location.hash).toBe("");
  expect(store.get().load).toBeUndefined();
});

it("takes a send once and restores a refusal to its originating draft", async () => {
  await load("a");
  const draft = (id = "a") => composer(store.get(), id);
  store.editComposer("a", " first ");
  expect(sendPrompt("a")).toBe(true);
  expect(draft().text).toBe("");
  store.editComposer("a", "next");
  expect(sendPrompt("a")).toBe(false);
  expect(recording.operations[0]).toMatchObject({
    method: "session/send",
    params: { session_id: "a", text: " first " },
  });
  await load("b");
  recording.operations[0].reject(new Disconnected("connection lost"));
  await Promise.resolve();
  expect(draft()).toEqual({ text: " first \nnext", error: "connection lost" });
  expect(draft("b").text).toBe("");
  expect(sendPrompt("a")).toBe(true);
  expect(draft().error).toBeUndefined();
  store.editComposer("a", "later");
  recording.operations[1].resolve();
  await Promise.resolve();
  expect(draft().text).toBe("later");
  store.apply([{ method: "session/update", params: { session_id: "a", type: "state", state: "requires_action" } }]);
  expect(interruptSession("a")).toBe(true);
  expect(interruptSession("a")).toBe(false);
  expect(sendPrompt("a")).toBe(false);
  expect(recording.operations[2]).toMatchObject({ method: "session/interrupt", params: { session_id: "a" } });
  recording.operations[2].reject(new Error("refused"));
  await Promise.resolve();
  expect(draft()).toEqual({ text: "later", error: "refused" });
  expect(sendPrompt("a")).toBe(true);
  store.apply([{ method: "session/destroyed", params: { session_id: "a" } }]);
  recording.operations[3].reject(new Error("not found"));
  await Promise.resolve();
  expect(store.get().composers.has("a")).toBe(false);
});

it("deduplicates each pending mark across selections and newer positions", async () => {
  await load("a");
  markRead();
  await load("b");
  markRead();
  await load("a");
  markRead();
  const a10 = { session_id: "a", through: 10 };
  const b10 = { session_id: "b", through: 10 };
  const a11 = { session_id: "a", through: 11 };
  expect(recording.marks).toEqual([a10, b10]);
  store.apply([{ method: "session/unread", params: { session_id: "a", unread: 11 } }]);
  markRead();
  expect(recording.marks).toEqual([a10, b10, a11]);
  recording.replies[0].resolve();
  await Promise.resolve();
  markRead();
  expect(recording.marks).toEqual([a10, b10, a11]);
  recording.replies[2].reject();
  await Promise.resolve();
  expect(recording.marks).toEqual([a10, b10, a11]);
  markRead();
  expect(recording.marks).toEqual([a10, b10, a11, a11]);
});
