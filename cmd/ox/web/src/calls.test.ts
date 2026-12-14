// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  approveSession,
  configureSession,
  connected,
  createSession,
  demandFiles,
  demandPreviews,
  interruptSession,
  listingChanged,
  markRead,
  notificationsApplied,
  openSettings,
  removeOpenRouter,
  routeChanged,
  saveOpenRouter,
  sendPrompt,
  stopProcess,
  toggleFolder,
  unpairDevices,
} from "./calls.ts";
import { Disconnected, type Rpc, RpcError } from "./connection.ts";
import { previewTarget } from "./files.ts";
import { currentRoute, replace, select, subscribeRoute } from "./navigation.ts";
import { attachFiles } from "./promptStorage.ts";
import type { Catalog, Changes, FileContent, FolderEntry, ImageData, Methods, Workspace } from "./protocol.ts";
import { parseRoute } from "./route.ts";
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

// Tests choose when each outstanding operation settles.
function recordingRpc(workspaces = listing("a", "b")) {
  const folders: {
    session_id: string;
    path: string;
    resolve(entries: FolderEntry[]): Promise<void>;
    reject(error: Error): Promise<void>;
  }[] = [];
  const changes: { session_id: string; resolve(data: Changes): Promise<void>; reject(error: Error): Promise<void> }[] =
    [];
  const previews: {
    method: string;
    params: unknown;
    resolve(data: FileContent | ImageData): Promise<void>;
    reject(error: Error): Promise<void>;
  }[] = [];
  const openrouter: {
    method: string;
    params: unknown;
    resolve: (data?: { key_set: boolean }) => void;
    reject: (error: Error) => void;
  }[] = [];
  const pairing: { method: string; resolve: (data: { code?: string }) => void; reject: (error: Error) => void }[] = [];
  const marks: Methods["session/mark_read"][0][] = [];
  const replies: { resolve: () => void; reject: () => void }[] = [];
  const operations: { method: string; params: unknown; resolve: () => void; reject: (error: Error) => void }[] = [];
  const probes: { workspace_id: string; resolve: (repository: boolean) => void }[] = [];
  const rpc: Rpc = <M extends keyof Methods>(method: M, params: Methods[M][0]) => {
    switch (method) {
      case "session/list_folder":
        return new Promise<Methods[M][1]>((resolve, reject) =>
          folders.push({
            ...(params as Methods["session/list_folder"][0]),
            async resolve(entries) {
              resolve({ entries } as Methods[M][1]);
              await Promise.resolve();
            },
            async reject(error) {
              reject(error);
              await Promise.resolve();
            },
          }),
        );
      case "session/list_changes":
        return new Promise<Methods[M][1]>((resolve, reject) =>
          changes.push({
            ...(params as Methods["session/list_changes"][0]),
            async resolve(data) {
              resolve(data);
              await Promise.resolve();
            },
            async reject(error) {
              reject(error);
              await Promise.resolve();
            },
          }),
        );
      case "session/read_file":
      case "session/image":
        return new Promise<Methods[M][1]>((resolve, reject) =>
          previews.push({
            method,
            params,
            async resolve(data) {
              resolve(data as Methods[M][1]);
              await Promise.resolve();
              await Promise.resolve();
            },
            async reject(error) {
              reject(error);
              await Promise.resolve();
              await Promise.resolve();
            },
          }),
        );
      case "remote/pairing":
      case "remote/unpair":
        return new Promise<Methods[M][1]>((resolve, reject) => {
          pairing.push({ method, resolve: (data) => resolve(data as Methods[M][1]), reject });
        });
      case "openrouter/get":
      case "openrouter/set":
      case "openrouter/clear":
        return new Promise<Methods[M][1]>((resolve, reject) => {
          openrouter.push({ method, params, resolve: (data) => resolve((data ?? {}) as Methods[M][1]), reject });
        });
      case "workspace/list":
        return Promise.resolve({ workspaces } as Methods[M][1]);
      case "harness/list":
        return Promise.resolve(catalog as Methods[M][1]);
      case "session/get":
        return Promise.resolve({
          ...catalog.defaults,
          state: "idle",
          history: [],
          processes: [],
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
      case "session/stop_and_send":
      case "session/queue_follow_up":
      case "session/send":
      case "session/approve":
      case "session/configure":
      case "session/stop_process":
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
  return { rpc, marks, replies, operations, probes, folders, changes, previews, openrouter, pairing };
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
  select(undefined);
  for (const stop of unsubscribe) stop();
  demandFiles();
  demandPreviews();
  store.unload();
  store.closeDialog();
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

const folder = (name: string) => ({ name, folder: true });
const file = (name: string) => ({ name, folder: false });
const invalidate = (session_id = "a") =>
  notificationsApplied([{ method: "session/update", params: { session_id, type: "exited" } }]);

function go(hash: string) {
  replace(parseRoute(hash));
  const target = previewTarget(currentRoute());
  demandPreviews(target ? [target] : []);
}

const openRouterReading = () => {
  const dialog = store.get().dialog;
  expect(dialog?.kind).toBe("settings");
  return dialog?.kind === "settings" && dialog.openrouter;
};

it("reads pairing on demand, rotates only a ready pairing, and drops obsolete replies", async () => {
  const { pairing } = recording;
  const reading = () => {
    const dialog = store.get().dialog;
    return dialog?.kind === "settings" && dialog.pairing;
  };
  expect(pairing).toHaveLength(0);
  openSettings();
  unpairDevices();
  expect(pairing.map((r) => r.method)).toEqual(["remote/pairing"]);
  pairing[0].resolve({});
  await Promise.resolve();
  expect(reading()).toEqual({ status: "off" });
  unpairDevices();
  expect(pairing).toHaveLength(1);
  connected(recording.rpc);
  const code = "ox://mac.local:9443?fingerprint=fp&secret=s";
  pairing[1].resolve({ code });
  await Promise.resolve();
  expect(reading()).toEqual({ status: "ready", code, address: "mac.local:9443" });
  unpairDevices();
  unpairDevices();
  expect(pairing.slice(2).map((r) => r.method)).toEqual(["remote/unpair"]);
  connected(recording.rpc);
  pairing[2].reject(new Error("obsolete"));
  await Promise.resolve();
  expect(reading()).toEqual({ status: "loading" });
  pairing[3].resolve({ code: "not a URL" });
  await Promise.resolve();
  expect(reading()).toEqual({ status: "failed", error: "Invalid pairing code" });
  connected(recording.rpc);
  store.closeDialog();
  pairing[4].resolve({ code });
  await Promise.resolve();
  expect(store.get().dialog).toBeUndefined();
});

it("reads OpenRouter only on demand and settles key changes through daemon replies", async () => {
  const { openrouter } = recording;
  expect(openrouter).toHaveLength(0);
  openSettings();
  expect(openrouter).toHaveLength(1);
  expect(openrouter[0]).toMatchObject({ method: "openrouter/get", params: {} });
  expect(openRouterReading()).toEqual({ status: "loading" });
  saveOpenRouter("key");
  removeOpenRouter();
  expect(openrouter).toHaveLength(1);
  openrouter[0].resolve({ key_set: false });
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "ready", key_set: false });
  saveOpenRouter("");
  saveOpenRouter(" \t ");
  removeOpenRouter();
  store.setLink("connecting");
  saveOpenRouter("key");
  store.setLink("connected");
  expect(openrouter).toHaveLength(1);
  saveOpenRouter(" key ");
  saveOpenRouter("other");
  removeOpenRouter();
  expect(openrouter).toHaveLength(2);
  expect(openrouter[1]).toMatchObject({ method: "openrouter/set", params: { key: " key " } });
  expect(openRouterReading()).toEqual({ status: "saving" });
  openrouter[1].reject(new RpcError("write refused", -32000));
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "ready", key_set: false, error: "write refused" });
  saveOpenRouter("key");
  expect(openRouterReading()).toEqual({ status: "saving" });
  openrouter[2].resolve();
  await Promise.resolve();
  expect(openRouterReading()).toMatchObject({ status: "ready", key_set: true });
  saveOpenRouter("other");
  expect(openrouter).toHaveLength(3);
  removeOpenRouter();
  removeOpenRouter();
  saveOpenRouter("other");
  expect(openrouter).toHaveLength(4);
  expect(openrouter[3]).toMatchObject({ method: "openrouter/clear", params: {} });
  expect(openRouterReading()).toEqual({ status: "removing" });
  openrouter[3].reject(new RpcError("clear refused", -32000));
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "ready", key_set: true, error: "clear refused" });
  removeOpenRouter();
  openrouter[4].resolve();
  await Promise.resolve();
  expect(openRouterReading()).toMatchObject({ status: "ready", key_set: false });
});

it("distinguishes a failed presence read and ignores replies after closing or reconnecting", async () => {
  const { openrouter } = recording;
  openSettings();
  store.closeDialog();
  openSettings();
  openrouter[0].resolve({ key_set: true });
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "loading" });
  connected(recording.rpc);
  openrouter[1].reject(new RpcError("obsolete", -32000));
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "loading" });
  openrouter[2].reject(new RpcError("read refused", -32000));
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "failed", error: "read refused" });
  saveOpenRouter("key");
  removeOpenRouter();
  expect(openrouter).toHaveLength(3);
  connected(recording.rpc);
  openrouter[3].resolve({ key_set: true });
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "ready", key_set: true });
  removeOpenRouter();
  connected(recording.rpc);
  expect(openrouter).toHaveLength(6);
  expect(openrouter[5]).toMatchObject({ method: "openrouter/get", params: {} });
  openrouter[4].resolve();
  await Promise.resolve();
  expect(openRouterReading()).toEqual({ status: "loading" });
  openrouter[5].resolve({ key_set: false });
  await Promise.resolve();
  saveOpenRouter("key");
  store.closeDialog();
  store.showDialog({ kind: "add" });
  openrouter[6].reject(new RpcError("obsolete write", -32000));
  await Promise.resolve();
  expect(store.get().dialog).toEqual({ kind: "add" });
  connected(recording.rpc);
  expect(openrouter).toHaveLength(7);
});

it("refreshes only visible files, retaining hidden readings until dropped", async () => {
  const one = previewTarget(parseRoute("#a/files/one"))!;
  const two = previewTarget(parseRoute("#a/files/two"))!;
  const { previews } = recording;
  demandPreviews([one, two]);
  expect(previews.map((r) => r.params)).toEqual([
    { session_id: "a", path: "one" },
    { session_id: "a", path: "two" },
  ]);
  await previews[0].resolve({ text: "one" });
  await previews[1].resolve({ text: "two" });
  demandPreviews([two], new Set([one.key, two.key]));
  invalidate();
  expect(previews).toHaveLength(3);
  expect(previews[2].params).toMatchObject({ path: "two" });
  expect(store.get().previews.get(one.key)?.status).toBe("ready");
  demandPreviews([one]);
  expect(previews[3].params).toMatchObject({ path: "one" });
  expect(store.get().previews.get(one.key)).toEqual({ status: "loading", data: { text: "one" } });
  expect(store.get().previews.has(two.key)).toBe(false);
});

it("reads demanded previews, rejects obsolete successes and failures, and clears on Back", async () => {
  const { previews } = recording;
  go("#a");
  go("#a/files");
  expect(previews).toHaveLength(0);
  go("#a/files/one");
  go("#b/files/one");
  go("#a/files/one");
  expect(previews.map(({ method, params }) => ({ method, params }))).toEqual(
    ["a", "b", "a"].map((session_id) => ({ method: "session/read_file", params: { session_id, path: "one" } })),
  );
  await previews[2].resolve({ text: "current" });
  const current = store.get().previews.get(location.hash);
  go(location.hash);
  demandFiles("a");
  demandFiles();
  expect(previews).toHaveLength(3);
  await previews[0].resolve({ text: "old" });
  await previews[1].reject(new Error("old failure"));
  expect(store.get().previews.get(location.hash)).toBe(current);
  go("#a/files/two");
  go("#a/files");
  await previews[3].resolve({ text: "obsolete" });
  expect(store.get().previews.size).toBe(0);
  go("#a/image/one");
  expect(previews[4]).toMatchObject({ method: "session/image", params: { session_id: "a", image_id: "one" } });
  await previews[4].reject(new RpcError("image not found", -32001));
  expect(store.get().previews.get(location.hash)).toEqual({ status: "failed", error: "image not found" });
});

it("retains preview on reconnect and coalesces file invalidations independently of the tree", async () => {
  go("#a/files/one");
  const { previews } = recording;
  await previews[0].resolve({ text: "original" });
  invalidate();
  invalidate();
  invalidate("b");
  invalidate();
  expect(previews).toHaveLength(2);
  expect(store.get().previews.get(location.hash)).toEqual({ status: "loading", data: { text: "original" } });
  await previews[1].resolve({ text: "updated" });
  expect(previews).toHaveLength(3);
  const next = recordingRpc();
  connected(next.rpc);
  await Promise.resolve();
  expect(next.previews).toHaveLength(1);
  expect(store.get().previews.get(location.hash)).toEqual({ status: "loading", data: { text: "updated" } });
  await previews[2].reject(new Error("old connection"));
  await next.previews[0].resolve({ text: "fresh" });
  expect(store.get().previews.get(location.hash)).toEqual({ status: "ready", data: { text: "fresh" } });
  go("#a/image/one");
  const image = { mime_type: "image/png", data: "bytes" };
  await next.previews[1].resolve(image);
  invalidate();
  expect(next.previews).toHaveLength(2);
  expect(store.get().previews.get(location.hash)).toEqual({ status: "ready", data: { image } });
});

it("waits for a connection when opening a preview offline", async () => {
  store.setLink("reconnecting");
  go("#a/image/one");
  expect(recording.previews).toHaveLength(0);
  expect(store.get().previews.get(location.hash)).toMatchObject({ status: "loading" });
  store.setLink("connected");
  const next = recordingRpc();
  connected(next.rpc);
  await Promise.resolve();
  expect(next.previews[0]).toMatchObject({ method: "session/image", params: { session_id: "a", image_id: "one" } });
  await next.previews[0].reject(new Disconnected("closed"));
  expect(store.get().previews.get(location.hash)).toMatchObject({ status: "loading" });
});

it("reads only requested paths, coalesces invalidations independently and forgets collapsed reads", async () => {
  const { folders, changes } = recording;
  demandFiles("a");
  demandFiles("a");
  invalidate("b");
  notificationsApplied([{ method: "session/update", params: { session_id: "a", type: "text_delta", text: "hi" } }]);
  expect(folders.map(({ session_id, path }) => [session_id, path])).toEqual([["a", ""]]);
  expect(changes.map((c) => c.session_id)).toEqual(["a"]);
  await folders[0].resolve([folder("src")]);
  toggleFolder("src");
  await folders[1].resolve([folder("nested")]);
  toggleFolder("src/nested");
  invalidate();
  invalidate();
  invalidate();
  expect(folders.map((f) => f.path)).toEqual(["", "src", "src/nested", "", "src"]);
  expect(changes).toHaveLength(1);
  toggleFolder("src");
  await folders[2].resolve([file("obsolete")]);
  await folders[4].reject(new Error("obsolete"));
  await folders[3].resolve([folder("src")]);
  expect(folders.map((f) => f.path)).toEqual(["", "src", "src/nested", "", "src", ""]);
  expect([...store.get().files!.folders.keys()]).toEqual([""]);
  await changes[0].resolve({ branch: "old", files: [] });
  expect(changes).toHaveLength(2);
  await changes[1].resolve({ files: [{ path: "gone", status: "deleted", added: 0, removed: 2 }] });
  await folders[5].resolve([file("current")]);
  expect(store.get().files!.folders.get("")).toEqual({ status: "ready", data: [file("current")] });
  expect(store.get().files!.git).toMatchObject({ status: "ready", data: { branch: undefined, removed: 2 } });
  demandFiles();
  invalidate();
  expect(changes).toHaveLength(2);
});

it("rejects both late outcomes after a session round trip", async () => {
  const { folders, changes } = recording;
  for (const id of ["a", "b", "a"]) demandFiles(id);
  await folders[2].resolve([file("latest")]);
  await changes[2].reject(new RpcError("not a git repository", -32000));
  const current = store.get().files;
  await folders[0].reject(new Error("old failure"));
  await changes[0].resolve({ branch: "old", files: [] });
  await folders[1].resolve([file("b")]);
  await changes[1].reject(new Error("obsolete failure"));
  expect(store.get().files).toBe(current);
  expect(current?.git).toEqual({ status: "ready", data: null });
});

it("replaces even a still-connected stream, keeps rows during refresh and drops removed folders", async () => {
  demandFiles("a", "src/selected");
  const { folders, changes } = recording;
  expect(folders.map((f) => f.path)).toEqual([""]);
  await folders[0].resolve([folder("src"), folder("closed")]);
  await folders[1].resolve([file("selected")]);
  await changes[0].resolve({ branch: "old", files: [] });
  invalidate();
  const next = recordingRpc();
  connected(next.rpc);
  await Promise.resolve();
  expect(next.folders.map((f) => f.path)).toEqual(["", "src"]);
  expect(store.get().files!.folders.get("src")).toEqual({ status: "loading", data: [file("selected")] });
  expect(store.get().files!.git).toMatchObject({ status: "loading", data: { branch: "old" } });
  await folders[2].reject(new Error("old stream"));
  await changes[1].resolve({ branch: "obsolete", files: [] });
  expect(store.get().files!.git).toMatchObject({ status: "loading", data: { branch: "old" } });
  await next.folders[0].resolve([file("other")]);
  await next.folders[1].resolve([file("removed")]);
  await next.changes[0].reject(new Error("git failed"));
  expect(store.get().files!.git).toEqual({ status: "failed", error: "git failed" });
  expect([...store.get().files!.folders.keys()]).toEqual([""]);
  expect(store.get().files!.folders.get("")).toEqual({ status: "ready", data: [file("other")] });
});

it("clears the route and transcript when another client deletes the selected session", async () => {
  await load("a");
  store.apply([{ method: "session/destroyed", params: { session_id: "b" } }]);
  expect(location.hash).toBe("#a");
  expect(store.get().load).toMatchObject({ id: "a", status: "loaded" });
  store.apply([{ method: "session/destroyed", params: { session_id: "a" } }]);
  expect(location.hash).toBe("");
  expect(store.get().load).toBeUndefined();
});

it("deselects an archived session and drops its pending file reads without refreshing them", async () => {
  await load("a");
  go("#a/files/one");
  demandFiles("a");
  const { folders, changes, previews } = recording;
  const archive = (session_id: string) => {
    const batch = [{ method: "session/archived", params: { session_id } }] as const;
    store.apply(batch);
    notificationsApplied(batch);
  };
  archive("b");
  expect(location.hash).toBe("#a/files/one");
  archive("a");
  expect(location.hash).toBe("");
  expect(store.get().load).toBeUndefined();
  await folders[0].reject(new Error("worktree removed"));
  await changes[0].reject(new Error("worktree removed"));
  await previews[0].reject(new Error("worktree removed"));
  expect(store.get().files).toBeUndefined();
  expect(store.get().previews.size).toBe(0);
  go("#a/files/one");
  expect(location.hash).toBe("#a");
  demandFiles("a");
  expect(folders).toHaveLength(1);
  expect(changes).toHaveLength(1);
  const archived = previewTarget(parseRoute("#a/files/one"))!;
  demandPreviews([archived]);
  expect(store.get().previews.get(archived.key)).toEqual({ status: "failed", error: "session is archived" });
  expect(previews).toHaveLength(1);
  go("#a/image/one");
  expect(previews[1]).toMatchObject({ method: "session/image" });
});

it("deselects even when an unarchive arrives in the same notification batch", async () => {
  await load("a");
  go("#a/files/one");
  demandFiles("a");
  const batch = [
    { method: "session/archived", params: { session_id: "a" } },
    { method: "session/unarchived", params: { session_id: "a" } },
  ] as const;
  store.apply(batch);
  notificationsApplied(batch);
  expect(location.hash).toBe("");
  expect(store.get().files).toBeUndefined();
  expect(store.get().previews.size).toBe(0);
});

it("deselects on reconnect when the replacement listing reports an archive", async () => {
  await load("a");
  go("#a/files/one");
  demandFiles("a");
  const workspaces = listing("a", "b");
  workspaces[0].sessions[0].archived = true;
  const next = recordingRpc(workspaces);
  connected(next.rpc);
  await Promise.resolve();
  expect(location.hash).toBe("");
  expect(store.get().files).toBeUndefined();
  expect(store.get().previews.size).toBe(0);
  expect(next.folders).toHaveLength(0);
  expect(next.changes).toHaveLength(0);
  expect(next.previews).toHaveLength(0);
});

it("clears the selected session when reconnect's replacement listing loses it", async () => {
  await load("a");
  store.setListing(listing("b"));
  expect(location.hash).toBe("");
  expect(store.get().load).toBeUndefined();
});

it("requests only the chosen process stop and surfaces its refusal", async () => {
  await load("a");
  const response = stopProcess("a", "watcher");
  expect(recording.operations.map(({ method, params }) => ({ method, params }))).toEqual([
    { method: "session/stop_process", params: { session_id: "a", process_id: "watcher" } },
  ]);
  recording.operations[0].reject(new Error("unknown process_id"));
  await response;
  expect(store.get().dialog).toMatchObject({ title: "Can’t Stop Process", message: "unknown process_id" });
});

it.each(["send", "queue", "stop_and_send"] as const)(
  "takes %s once and restores a refusal to its originating draft",
  async (kind) => {
    await load("a");
    const draft = (id = "a") => composer(store.get(), id);
    store.apply([{ method: "session/update", params: { session_id: "a", type: "state", state: "running" } }]);
    store.editComposer("a", " first ");
    expect(sendPrompt("a", kind)).toBe(true);
    expect(draft().text).toBe("");
    store.editComposer("a", "next");
    expect(sendPrompt("a", kind)).toBe(false);
    expect(recording.operations[0]).toMatchObject({
      method: { send: "session/send", queue: "session/queue_follow_up", stop_and_send: "session/stop_and_send" }[kind],
      params: { session_id: "a", text: " first " },
    });
    expect(configureSession("a", { field: "model", harness: "pi", value: "other" })).toBe(false);
    await load("b");
    recording.operations[0].reject(new Disconnected("connection lost"));
    await Promise.resolve();
    expect(draft()).toEqual({
      text: " first \nnext",
      error:
        kind === "stop_and_send"
          ? "Connection lost. Check the transcript after reconnecting before sending again."
          : "connection lost",
    });
    expect(recording.operations).toHaveLength(1);
    if (kind !== "send") expect(sendPrompt("a", kind)).toBe(false);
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
  },
);

it("locks configure only until RPC acceptance and preserves the originating editor", async () => {
  await load("a");
  store.editComposer("a", "unsent");
  const selection = { field: "model", harness: "pi", value: "other" } as const;
  expect(configureSession("a", { ...selection, harness: "claude" })).toBe(false);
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
  expect(store.get().drafts.get(id)?.items).toHaveLength(1);
  expect(store.get().drafts.has(other)).toBe(false);
  expect(composer(store.get(), "a").items).toBeUndefined();
  expect(location.hash).toBe("#a");
});

it.each(["send", "stop_and_send"] as const)(
  "%s restores taken images ahead of later attachments without an extra line",
  async (kind) => {
    await load("a");
    store.apply([{ method: "session/update", params: { session_id: "a", type: "state", state: "requires_action" } }]);
    const target = { kind: "session", id: "a" } as const;
    const image = { key: "first", type: "image/gif", bytes: new Uint8Array([1, 2, 3]) };
    const next = { ...image, key: "next" };
    store.editPrompt(target, () => ({ items: [image] }));
    expect(sendPrompt("a", kind)).toBe(true);
    expect(recording.operations[0]).toMatchObject({
      method: `session/${kind}`,
      params: { session_id: "a", text: "", images: ["AQID"] },
    });
    store.editPrompt(target, () => ({ text: "next", items: [next] }));
    recording.operations[0].reject(new Error("refused"));
    await Promise.resolve();
    expect(composer(store.get(), "a")).toMatchObject({ text: "next", items: [image, next] });
    expect(sendPrompt("a")).toBe(true);
    store.editPrompt(target, () => ({ items: [next] }));
    recording.operations[1].resolve();
    await Promise.resolve();
    expect(composer(store.get(), "a")).toMatchObject({ text: "", items: [next] });
  },
);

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
