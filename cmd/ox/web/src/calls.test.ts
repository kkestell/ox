// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  approveSession,
  configureSession,
  connected,
  createSession,
  interruptSession,
  listingChanged,
  markRead,
  routeChanged,
  sendPrompt,
} from "./calls.ts";
import { Disconnected, type Rpc } from "./connection.ts";
import { replace, select, subscribeRoute } from "./navigation.ts";
import { attachFiles } from "./promptStorage.ts";
import type { Catalog, Methods, Workspace } from "./protocol.ts";
import { composer, frontApproval, store } from "./store.ts";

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
  harnesses: {
    pi: {
      skills: true,
      models: [
        { id: "m", name: "M", efforts: null },
        { id: "other", name: "Other", efforts: null },
      ],
    },
  },
  permission_modes: [
    { id: "manual", name: "Manual" },
    { id: "auto", name: "Auto" },
  ],
  commands: [],
  defaults: { harness: "pi", model: "m", effort: "low", permission_mode: "manual" },
  ox_tools: { server: "ox", names: [] },
};

// Every call except a read mark answers immediately. The test controls when
// each mark settles, independently of the session currently selected.
function recordingRpc() {
  const marks: Methods["session/mark_read"][0][] = [];
  const replies: { resolve: () => void; reject: () => void }[] = [];
  const operations: { method: string; params: unknown; resolve: () => void; reject: (error: Error) => void }[] = [];
  const probes: { workspace_id: string; resolve: (repository: boolean) => void }[] = [];
  const rpc: Rpc = <M extends keyof Methods>(method: M, params: Methods[M][0]) => {
    switch (method) {
      case "workspace/list":
        return Promise.resolve({ workspaces: listing("a", "b") } as Methods[M][1]);
      case "harness/list":
        return Promise.resolve(catalog as Methods[M][1]);
      case "session/get":
        return Promise.resolve({
          ...catalog.defaults,
          state: "idle",
          history: [],
          approvals: [],
          queued: [],
        } as Methods[M][1]);
      case "session/mark_read":
        marks.push(params as Methods["session/mark_read"][0]);
        return new Promise<Methods[M][1]>((resolve, reject) => {
          replies.push({ resolve: () => resolve({} as Methods[M][1]), reject: () => reject(new Error("refused")) });
        });
      case "workspace/get":
        return new Promise<Methods[M][1]>((resolve) =>
          probes.push({
            ...(params as Methods["workspace/get"][0]),
            resolve: (repository) => resolve({ repository } as Methods[M][1]),
          }),
        );
      case "session/create":
      case "session/send":
      case "session/approve":
      case "session/configure":
      case "session/interrupt":
        return new Promise<Methods[M][1]>((resolve, reject) => {
          operations.push({
            method,
            params,
            resolve: () =>
              resolve(
                (method === "session/create"
                  ? { session_id: "created", message_id: "m" }
                  : method === "session/send"
                    ? { message_id: "m" }
                    : {}) as Methods[M][1],
              ),
            reject,
          });
        });
      default:
        throw new Error(`unexpected call: ${method}`);
    }
  };
  return { rpc, marks, replies, operations, probes };
}

let recording: ReturnType<typeof recordingRpc>;
let unsubscribe: (() => void)[];

beforeEach(async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  unsubscribe = [subscribeRoute(routeChanged), store.subscribe(listingChanged)];
  recording = recordingRpc();
  connected(recording.rpc);
  store.setLink("connected");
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
  expect(configureSession("a", { field: "model", harness: "pi", value: "other" })).toBe(false);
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

it("locks configure only until RPC acceptance and preserves the originating editor", async () => {
  await load("a");
  store.editComposer("a", "unsent");
  const selection = { field: "model", harness: "pi", value: "other" } as const;
  expect(configureSession("a", { ...selection, harness: "ur" })).toBe(false);
  expect(configureSession("a", selection)).toBe(true);
  expect(recording.operations[0]).toMatchObject({
    method: "session/configure",
    params: { session_id: "a", model: "other" },
  });
  expect(configureSession("a", selection)).toBe(false);
  expect(sendPrompt("a")).toBe(false);
  expect(interruptSession("a")).toBe(false);
  store.apply([
    {
      method: "session/configured",
      params: { ...catalog.defaults, session_id: "a", pending: { model: "other", effort: "" } },
    },
  ]);
  recording.operations[0].resolve();
  await Promise.resolve();
  expect(composer(store.get(), "a").text).toBe("unsent");
  expect(sendPrompt("a")).toBe(true);
  recording.operations[1].resolve();
  await Promise.resolve();
  store.editComposer("a", "keep");
  expect(configureSession("a", { field: "model", harness: "pi", value: "m" })).toBe(true);
  await load("b");
  expect(configureSession("b", selection)).toBe(true);
  recording.operations[2].reject(new Error("refused"));
  await Promise.resolve();
  expect(composer(store.get(), "a").text).toBe("keep");
  expect(composer(store.get(), "b").pending?.kind).toBe("configure");
  expect(store.get().dialog).toMatchObject({ title: "Can’t Configure Session", message: "refused" });
  store.closeDialog();
  recording.operations[3].resolve();
  await Promise.resolve();
});

it("answers the selected front request once, independently of sending, and settles refusals", async () => {
  await load("a");
  const request = { tool_name: "Read", input: { path: "notes" } };
  store.apply([{ method: "session/update", params: { session_id: "a", type: "approval", request_id: "r1", request } }]);
  const response = { behavior: "allow", updatedInput: request.input } as const;
  expect(approveSession("b", "r1", response)).toBe(false);
  expect(approveSession("a", "stale", response)).toBe(false);
  expect(approveSession("a", "r1", response)).toBe(true);
  expect(approveSession("a", "r1", response)).toBe(false);
  expect(recording.operations[0]).toMatchObject({
    method: "session/approve",
    params: { session_id: "a", request_id: "r1", response },
  });
  store.editComposer("a", "queued prompt");
  expect(sendPrompt("a")).toBe(true);
  recording.operations[1].resolve();
  recording.operations[0].reject(new Error("refused"));
  await Promise.resolve();
  expect(store.get().dialog).toMatchObject({ kind: "failed", message: "refused" });
  expect(frontApproval(store.get(), "a")?.request_id).toBe("r1");
  store.closeDialog();
  expect(approveSession("a", "r1", response)).toBe(true);
  store.apply([
    { method: "session/update", params: { session_id: "a", type: "approval_cancelled", request_id: "r1" } },
  ]);
  recording.operations[2].reject(new Error("no longer pending"));
  await Promise.resolve();
  expect(store.get().dialog).toBeUndefined();
  expect(frontApproval(store.get(), "a")).toBeUndefined();
});

it("probes only the open draft and never settles an older A–B–A probe or navigates away after a late create", async () => {
  store.setListing([...listing("a"), { workspace_id: "b", path: "/b", created_at: "", sessions: [] }]);
  const id = store.startDraft("w")!;
  const target = { kind: "draft", id } as const;
  const form = store.get().drafts.get(id)!.form;
  store.editPrompt(target, () => ({ text: "  first  " }));
  expect(recording.probes).toHaveLength(0);
  replace(target);
  store.editForm(id, { ...form, workspace_id: "b" });
  store.editForm(id, form);
  expect(recording.probes.map((p) => p.workspace_id)).toEqual(["w", "b", "w"]);
  recording.probes[0].resolve(true);
  recording.probes[1].resolve(true);
  await Promise.resolve();
  expect(createSession(id)).toBe(false);
  recording.probes[2].resolve(false);
  await Promise.resolve();
  expect(createSession(id)).toBe(true);
  expect(createSession(id)).toBe(false);
  store.editPrompt(target, () => ({ text: "lost" }));
  store.discardDraft(id);
  expect(recording.operations[0].params).toEqual({ ...catalog.defaults, workspace_id: "w", text: "  first  " });
  recording.operations[0].reject(new Error("refused"));
  await Promise.resolve();
  expect(store.get().drafts.get(id)).toMatchObject({ text: "  first  ", error: "refused" });
  expect(createSession(id)).toBe(true);
  await load("a");
  recording.operations[1].resolve();
  await Promise.resolve();
  expect(location.hash).toBe("#a");
  expect(store.get().drafts.has(id)).toBe(false);
  expect(store.get().listing?.flatMap((w) => w.sessions.map((s) => s.session_id))).not.toContain("created");
});

it("keeps pending image-only drafts when leaving and releases them if their last read fails", async () => {
  const id = store.startDraft("w")!;
  const target = { kind: "draft", id } as const;
  replace(target);
  const first = Promise.withResolvers<ArrayBuffer>();
  const read = attachFiles(store, target, [{ size: 3, arrayBuffer: () => first.promise } as File]);
  const other = store.startDraft("w", id)!;
  expect(other).not.toBe(id);
  const otherTarget = { kind: "draft", id: other } as const;
  replace(otherTarget);
  expect(store.get().drafts.has(id)).toBe(true);
  const second = Promise.withResolvers<ArrayBuffer>();
  const rejected = attachFiles(store, otherTarget, [{ size: 3, arrayBuffer: () => second.promise } as File]);
  await load("a");
  first.resolve(new Uint8Array([255, 216, 255]).buffer);
  second.resolve(new Uint8Array([0, 0, 0]).buffer);
  await Promise.all([read, rejected]);
  expect(store.get().drafts.get(id)?.images).toHaveLength(1);
  expect(store.get().drafts.has(other)).toBe(false);
  expect(composer(store.get(), "a").images).toBeUndefined();
  expect(location.hash).toBe("#a");
});

it("restores taken images ahead of later attachments without an extra line", async () => {
  await load("a");
  const target = { kind: "session", id: "a" } as const;
  const image = { key: "first", type: "image/gif", bytes: new Uint8Array([1, 2, 3]) };
  const next = { ...image, key: "next" };
  store.editPrompt(target, () => ({ images: [image] }));
  expect(sendPrompt("a")).toBe(true);
  expect(recording.operations[0].params).toEqual({ session_id: "a", text: "", images: ["AQID"] });
  store.editPrompt(target, () => ({ text: "next", images: [next] }));
  recording.operations[0].reject(new Error("refused"));
  await Promise.resolve();
  expect(composer(store.get(), "a")).toMatchObject({ text: "next", images: [image, next] });
  expect(sendPrompt("a")).toBe(true);
  store.editPrompt(target, () => ({ images: [next] }));
  recording.operations[1].resolve();
  await Promise.resolve();
  expect(composer(store.get(), "a")).toMatchObject({ text: "", images: [next] });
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
