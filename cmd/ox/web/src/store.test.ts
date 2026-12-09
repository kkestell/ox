import { describe, expect, it, vi } from "vitest";
import type { Catalog, ListedSession, Notification, Update, Workspace } from "./protocol.ts";
import { createStore, readThrough } from "./store.ts";

const workspace = (id: string): Workspace => ({
  workspace_id: id,
  path: `/src/${id}`,
  created_at: "2026-12-08T00:00:00Z",
  sessions: [],
});

const session = (id: string): ListedSession => ({
  session_id: id,
  label: id,
  harness: "pi",
  created_at: "",
  directory: "/src/a",
  state: "idle",
});
const sessionCreated = (id: string): Notification => ({
  method: "session/created",
  params: { workspace_id: "a", ...session(id) },
});

const created = (id: string): Notification => {
  const { sessions: _, ...params } = workspace(id);
  return { method: "workspace/created", params };
};
const delta = (session_id: string, text: string): Notification => ({
  method: "session/update",
  params: { session_id, type: "text_delta", text },
});
const shown = (store: ReturnType<typeof createStore>) => {
  const load = store.get().load;
  if (!load || !("transcript" in load)) throw Error("no transcript");
  return load.transcript;
};
const removed = (id: string): Notification => ({ method: "workspace/removed", params: { workspace_id: id } });

const catalog: Catalog = {
  harnesses: {},
  permission_modes: [],
  defaults: { harness: "claude", model: "m", effort: "low", permission_mode: "manual" },
  ox_tools: { server: "ox", names: [] },
};

describe("store", () => {
  it("keeps hydrated drafts until the first listing and prunes them on removal", () => {
    const store = createStore(
      new Map([
        ["a", { text: "alpha" }],
        ["b", { text: "beta" }],
        ["missing", { text: "old" }],
      ]),
    );
    const before = store.get().composers;
    store.apply([delta("a", "before listing")]);
    expect(store.get().composers).toBe(before);
    store.setListing([{ ...workspace("a"), sessions: [session("a"), session("b")] }]);
    expect([...store.get().composers.keys()]).toEqual(["a", "b"]);
    const loaded = store.get().composers;
    store.apply([{ method: "session/labeled", params: { session_id: "a", label: "changed" } }]);
    expect(store.get().composers).toBe(loaded);
    store.apply([{ method: "session/destroyed", params: { session_id: "a" } }]);
    expect(store.get().composers.has("a")).toBe(false);
    expect(store.get().composers.get("b")).toBe(before.get("b"));
    store.setListing([]);
    expect(store.get().composers.size).toBe(0);
  });
  it("appends a created workspace, with no sessions, to a loaded listing", () => {
    const store = createStore();
    store.setListing([workspace("a")]);
    store.apply([created("b")]);
    expect(store.get().listing).toEqual([workspace("a"), workspace("b")]);
  });

  it("drops a removed workspace", () => {
    const store = createStore();
    store.setListing([workspace("a"), workspace("b")]);
    store.apply([removed("a")]);
    expect(store.get().listing).toEqual([workspace("b")]);
  });

  it("ignores workspace and session notifications before the listing loads", () => {
    const store = createStore();
    store.apply([created("a"), sessionCreated("s"), removed("a")]);
    expect(store.get().listing).toBeUndefined();
  });

  it("notifies a subscriber once for a batch of several changes", () => {
    const store = createStore();
    store.setListing([]);
    store.loaded(store.loading("s"), {
      history: [
        { type: "prompt", message_id: "go", text: "Go" },
        { type: "text_delta", text: "a" },
      ],
      approvals: [],
      queued: [],
    });
    const before = shown(store);
    const listener = vi.fn();
    store.subscribe(listener);
    store.apply([created("a"), delta("s", "b"), created("b"), delta("s", "c"), removed("a")]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(shown(store).tail?.text).toBe("abc");
    expect(shown(store).rows).toBe(before.rows);
    expect(shown(store).rows[0]).toBe(before.rows[0]);
    const after = shown(store);
    store.apply([delta("other", "unrelated")]);
    expect(shown(store)).toBe(after);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get().listing).toEqual([workspace("b")]);
  });

  it("keeps the same state and notifies none for a batch that changes nothing", () => {
    const store = createStore();
    store.setListing([{ ...workspace("a"), sessions: [session("s")] }]);
    const before = store.get();
    const listener = vi.fn();
    store.subscribe(listener);
    store.apply([
      { method: "session/update", params: { session_id: "s", type: "text_delta", text: "hi" } },
      { method: "session/update", params: { session_id: "s", type: "state", state: "idle" } },
      { method: "session/destroyed", params: { session_id: "missing" } },
      { method: "session/read", params: { session_id: "s" } },
      removed("missing"),
    ]);
    expect(store.get()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("appends and removes listed sessions", () => {
    const store = createStore();
    store.setListing([workspace("b"), { ...workspace("a"), sessions: [session("first")] }]);
    store.apply([sessionCreated("second")]);
    expect(store.get().listing?.[1].sessions).toEqual([session("first"), session("second")]);
    store.apply([{ method: "session/destroyed", params: { session_id: "first" } }]);
    expect(store.get().listing?.[1].sessions).toEqual([session("second")]);
  });

  it("applies pins, archives, labels, unread turns, and parking without losing other fields", () => {
    const store = createStore();
    store.setListing([workspace("a")]);
    store.apply([sessionCreated("s")]);
    const params = { session_id: "s" };
    const current = () => store.get().listing?.[0].sessions[0];
    store.apply([
      { method: "session/archived", params },
      { method: "session/pinned", params },
      { method: "session/unread", params: { ...params, unread: 7 } },
    ]);
    expect(current()).toEqual({ ...session("s"), archived: true, pinned: true, unread: 7 });
    store.apply([{ method: "session/unarchived", params }]);
    expect(current()).toEqual({ ...session("s"), pinned: true, unread: 7 });
    store.apply([
      { method: "session/unpinned", params },
      { method: "session/labeled", params: { ...params, label: "Renamed" } },
      { method: "session/update", params: { ...params, type: "parked" } },
      { method: "session/read", params },
    ]);
    expect(current()).toEqual({ ...session("s"), state: "parked", label: "Renamed" });
  });

  it("replaces only the updated session and its workspace", () => {
    const store = createStore();
    const a = { ...workspace("a"), sessions: [session("first"), session("second")] };
    const b = workspace("b");
    store.setListing([a, b]);
    store.apply([{ method: "session/update", params: { session_id: "first", type: "state", state: "running" } }]);
    const [changed, untouched] = store.get().listing!;
    expect(changed).not.toBe(a);
    expect(changed.sessions[0]).toEqual({ ...session("first"), state: "running" });
    expect(a.sessions[0].state).toBe("idle");
    expect(changed.sessions[1]).toBe(a.sessions[1]);
    expect(untouched).toBe(b);
  });

  it("keeps the section, collapse state, and open families when a reconnect replaces the listing", () => {
    const store = createStore();
    expect(store.get().section).toBe("workspaces");
    store.setSection("active");
    store.toggleCollapsed("active", "a");
    store.toggleFamily("s");
    store.setListing([workspace("a")]);
    expect(store.get().section).toBe("active");
    expect(store.get().collapsed.workspaces.has("a")).toBe(true);
    expect(store.get().openFamilies.has("s")).toBe(true);
    store.toggleFamily("s");
    expect(store.get().openFamilies.has("s")).toBe(false);
  });

  it("keeps the listing's reference when the catalog is set", () => {
    const store = createStore();
    store.setListing([workspace("a")]);
    const { listing } = store.get();
    store.setCatalog(catalog);
    expect(store.get().catalog).toBe(catalog);
    expect(store.get().listing).toBe(listing);
  });

  it("records the selected session's load and its answer", () => {
    const store = createStore();
    const request = store.loading("a");
    store.apply([delta("a", "one")]);
    expect(store.get().load).toEqual({ id: "a", status: "loading" });
    const prompt = { type: "prompt", message_id: "start", text: "Start" } as const;
    const history: Update[] = [
      prompt,
      { type: "tool_use", tool_use_id: "call", tool_name: "Bash", input: { command: "echo hi" } },
      { type: "text_delta", text: "one" },
    ];
    const approval = { request_id: "r1", request: { tool_use_id: "call" } };
    const queued = [
      { message_id: "take", text: "Next" },
      { message_id: "drop", text: "Cancel" },
      { message_id: "pending", text: "Pending" },
    ];
    const update = (session_id: string, update: Update): Notification => ({
      method: "session/update",
      params: { session_id, ...update },
    });
    store.apply([update("a", { type: "prompt_queued", message_id: "ignored", text: "Ignored" })]);
    store.loaded(request, { history, approvals: [approval], queued });
    expect([...shown(store).queued.keys()]).toEqual(["take", "drop", "pending"]);
    expect(shown(store).rows[1]).toMatchObject({ call: { kind: "active", approvals: ["r1"] } });
    store.apply([delta("a", " two")]);
    expect(shown(store).tail?.text).toBe("one two");
    const take = { type: "prompt", ...queued[0] } as const;
    store.apply([
      update("a", take),
      update("a", { type: "prompt_cancelled", ...queued[1] }),
      update("other", { type: "prompt_queued", message_id: "foreign", text: "Foreign" }),
    ]);
    const before = shown(store);
    expect([...before.queued.keys()]).toEqual(["pending"]);
    expect(before.rows.at(-1)).toMatchObject({ key: "input:take:0", text: "Next" });
    const refresh = store.loading("a");
    store.apply([
      delta("a", " ignored"),
      update("a", { type: "prompt_queued", message_id: "ignored", text: "Ignored" }),
    ]);
    expect(shown(store)).toBe(before);
    history.push({ type: "text_delta", text: " two" }, take);
    store.loaded(refresh, { history, approvals: [approval], queued: [{ message_id: "new", text: "New" }] });
    expect([...shown(store).queued.keys()]).toEqual(["new"]);
    expect(shown(store).rows.every((row, i) => row === before.rows[i])).toBe(true);
    expect(shown(store).rows[1]).toBe(before.rows[1]);
    const nextApproval = { ...approval, request_id: "r2" };
    store.loaded(store.loading("a"), { history, approvals: [nextApproval], queued: [] });
    expect(shown(store).rows[1]).not.toBe(before.rows[1]);
    expect(shown(store).rows[1]).toMatchObject({ call: { kind: "active", approvals: ["r2"] } });
    expect(shown(store).rows[0]).toBe(before.rows[0]);
    store.apply([
      { method: "session/update", params: { session_id: "a", type: "approval_answered", request_id: "r2" } },
    ]);
    expect(shown(store).rows[1]).toMatchObject({ call: { kind: "active", approvals: [] } });
    store.apply([
      {
        method: "session/update",
        params: {
          session_id: "a",
          type: "tool_result",
          tool_use_id: "call",
          result: { text: "hi\n", is_error: false },
        },
      },
    ]);
    expect(shown(store).rows[1]).toMatchObject({ call: { kind: "done", output: "hi\n" } });
    expect(shown(store).rows[0]).toBe(before.rows[0]);
  });

  it("drops a reply for a session no longer selected", () => {
    const store = createStore();
    const old = store.loading("a");
    store.loading("b");
    const current = store.loading("a");
    store.failed(old, "session not found");
    store.loaded(old, { history: [], approvals: [], queued: [] });
    expect(store.get().load).toBe(current);
    store.unload();
    store.loaded(current, { history: [], approvals: [], queued: [] });
    expect(store.get().load).toBeUndefined();
  });

  it("readThrough is the selected session's unread position once its load answers and the page is focused", () => {
    const store = createStore();
    store.setListing([{ ...workspace("a"), sessions: [{ ...session("s"), unread: 7 }, session("t")] }]);
    const request = store.loading("s");
    expect(readThrough(store.get(), "s", "focused")).toBeUndefined();
    store.loaded(request, { history: [], approvals: [], queued: [] });
    expect(readThrough(store.get(), "s", "focused")).toBe(7);
    expect(readThrough(store.get(), "s", "visible")).toBeUndefined();
    expect(readThrough(store.get(), "s", "hidden")).toBeUndefined();
    expect(readThrough(store.get(), "t", "focused")).toBeUndefined();
    store.apply([{ method: "session/read", params: { session_id: "s" } }]);
    expect(readThrough(store.get(), "s", "focused")).toBeUndefined();
    store.apply([{ method: "session/unread", params: { session_id: "s", unread: 9 } }]);
    const refresh = store.loading("s");
    expect(readThrough(store.get(), "s", "focused")).toBeUndefined();
    store.failed(refresh, "session not found");
    expect(readThrough(store.get(), "s", "focused")).toBeUndefined();
  });
});
