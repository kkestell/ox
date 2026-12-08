import { describe, expect, it, vi } from "vitest";
import type { Catalog, Workspace } from "./protocol.ts";
import { createStore } from "./store.ts";

const workspace = (id: string): Workspace => ({
  workspace_id: id,
  path: `/src/${id}`,
  created_at: "2026-12-08T00:00:00Z",
  sessions: [],
});

const created = (id: string) => {
  const { sessions: _, ...params } = workspace(id);
  return { method: "workspace/created", params };
};
const removed = (id: string) => ({ method: "workspace/removed", params: { workspace_id: id } });

const catalog: Catalog = {
  harnesses: {},
  permission_modes: [],
  defaults: { harness: "claude", model: "m", effort: "low", permission_mode: "manual" },
  ox_tools: { server: "ox", names: [] },
};

describe("store", () => {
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

  it("ignores workspace notifications before the listing loads", () => {
    const store = createStore();
    store.apply([created("a"), removed("a")]);
    expect(store.get().listing).toBeUndefined();
  });

  it("notifies a subscriber once for a batch of several changes", () => {
    const store = createStore();
    store.setListing([]);
    const listener = vi.fn();
    store.subscribe(listener);
    store.apply([created("a"), created("b"), removed("a")]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get().listing).toEqual([workspace("b")]);
  });

  it("keeps the same state and notifies none for a batch that changes nothing", () => {
    const store = createStore();
    store.setListing([workspace("a")]);
    const before = store.get();
    const listener = vi.fn();
    store.subscribe(listener);
    store.apply([
      { method: "session/update", params: { session_id: "s", type: "text_delta", text: "hi" } },
      removed("missing"),
    ]);
    expect(store.get()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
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
    store.loading("a");
    expect(store.get().load).toEqual({ id: "a", status: "loading" });
    store.loaded("a");
    expect(store.get().load).toEqual({ id: "a", status: "loaded" });
  });

  it("drops a reply for a session no longer selected", () => {
    const store = createStore();
    store.loading("a");
    store.loading("b");
    store.failed("a", "session not found");
    expect(store.get().load).toEqual({ id: "b", status: "loading" });
    store.unload();
    store.loaded("a");
    expect(store.get().load).toBeUndefined();
  });
});
