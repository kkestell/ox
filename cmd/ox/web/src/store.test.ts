import { describe, expect, it, vi } from "vitest";
import type { Catalog, ListedSession, Notification, Update, Workspace } from "./protocol.ts";
import { parseRoute } from "./route.ts";
import { approvalCount, createStore, frontApproval, readThrough, tabsOf } from "./store.ts";
import { focusedTab } from "./tabs.ts";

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
const renamed = (workspace_id: string, name?: string): Notification => ({
  method: "workspace/renamed",
  params: name === undefined ? { workspace_id } : { workspace_id, name },
});

const settings = {
  processes: [] as import("./protocol.ts").ShellProcess[],
  model: "m",
  effort: "low",
  permission_mode: "manual",
  state: "idle",
} as const;
const catalog: Catalog = {
  commands: [],
  harnesses: {},
  permission_modes: [],
  defaults: { harness: "claude", model: "m", effort: "low", permission_mode: "manual" },
  ox_tools: { server: "ox", names: [] },
};

describe("store", () => {
  it("focuses the route's tab without disturbing other panes or changing tabs for an inspector", () => {
    const store = createStore();
    store.showRoute(parseRoute("#a/files/readme"));
    const layout = tabsOf(store.get(), "a");
    expect(layout.preview).toBe("file:readme");
    expect(focusedTab(layout)).toBe(layout.preview);
    store.showRoute(parseRoute("#a/processes"));
    expect(tabsOf(store.get(), "a")).toBe(layout);
    store.showRoute(parseRoute("#a"));
    expect(focusedTab(tabsOf(store.get(), "a"))).toBe("chat");
  });

  it("keeps hydrated drafts and tabs until the first listing and prunes them on removal", () => {
    const store = createStore(
      new Map([
        ["a", { text: "alpha" }],
        ["b", { text: "beta" }],
        ["missing", { text: "old" }],
      ]),
    );
    store.showRoute(parseRoute("#a/files/test"));
    expect(store.get().tabs.has("a")).toBe(true);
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
    expect(store.get().tabs.has("a")).toBe(false);
    expect(store.get().composers.get("b")).toBe(before.get("b"));
    store.setListing([]);
    expect(store.get().composers.size).toBe(0);
  });
  it("keeps new-session forms independent, temporary while blank, and prunes by workspace rather than session ID", () => {
    const store = createStore();
    store.setCatalog({
      ...catalog,
      harnesses: {
        pi: { skills: true, models: [{ id: "m", name: "M", efforts: [{ id: "high", name: "High" }] }] },
        claude: { skills: true, models: [{ id: "m", name: "M", efforts: [{ id: "low", name: "Low" }] }] },
      },
    });
    store.setListing([{ ...workspace("a"), sessions: [session("same")] }, workspace("b")]);
    const id = store.startDraft("b")!;
    expect(store.startDraft("b", id)).toBe(id);
    const target = { kind: "draft", id } as const;
    store.editPrompt(target, () => ({ text: "first" }));
    const second = store.startDraft("b", id)!;
    expect(second).not.toBe(id);
    const draft = store.get().drafts.get(id)!;
    store.editForm(id, { ...draft.form, worktree: false });
    const other = store.get().drafts.get(second);
    store.chooseDraftSetting(id, { field: "model", harness: "pi", value: "m" });
    expect(store.get().drafts.get(id)).toEqual({
      ...draft,
      form: { ...draft.form, harness: "pi", effort: "high", worktree: false },
    });
    expect(store.get().drafts.get(second)).toBe(other);
    store.setLink("connected");
    store.setProbe({ id, workspace_id: "b", status: "loaded", repository: true });
    expect(store.beginCreate(id)).toBeDefined();
    const creating = store.get().drafts.get(id);
    store.chooseDraftSetting(id, { field: "model", harness: "claude", value: "m" });
    expect(store.get().drafts.get(id)).toBe(creating);
    store.hydrateComposers(new Map([["same", { text: "session" }]]), new Map([["same", { ...draft, id: "same" }]]));
    const refreshed = (efforts: { id: string; name: string }[] | null) =>
      store.setCatalog({
        ...catalog,
        harnesses: { claude: { skills: true, models: [{ id: "m", name: "M", efforts }] } },
      });
    const restored = () => store.get().drafts.get("same")!.form;
    refreshed([
      { id: "high", name: "High" },
      { id: "low", name: "Low" },
    ]);
    expect(restored()).toEqual(draft.form);
    refreshed([{ id: "high", name: "High" }]);
    expect(restored()).toEqual({ ...draft.form, effort: "high" });
    refreshed(null);
    expect(restored()).toEqual({ ...draft.form, effort: "" });
    store.apply([removed("b")]);
    expect(store.get().drafts.size).toBe(0);
    expect(store.get().composers.get("same")?.text).toBe("session");
  });
  it("adds, renames, and removes a workspace in a loaded listing", () => {
    const store = createStore();
    store.setListing([workspace("a")]);
    store.apply([created("b")]);
    expect(store.get().listing).toEqual([workspace("a"), workspace("b")]);
    store.apply([renamed("b", "Copper")]);
    expect(store.get().listing).toEqual([workspace("a"), { ...workspace("b"), name: "Copper" }]);
    const named = store.get();
    store.apply([renamed("missing", "Other"), renamed("b", "Copper")]);
    expect(store.get()).toBe(named);
    store.apply([renamed("b")]);
    expect(store.get().listing).toStrictEqual([workspace("a"), workspace("b")]);
    store.apply([removed("b")]);
    expect(store.get().listing).toEqual([workspace("a")]);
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
      ...settings,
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
    store.apply([
      { method: "session/unarchived", params },
      { method: "session/paused", params },
    ]);
    expect(current()).toEqual({ ...session("s"), pinned: true, paused: true, unread: 7 });
    store.apply([
      { method: "session/unpinned", params },
      { method: "session/resumed", params },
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
    const apply = (u: Update) => store.apply([{ method: "session/update", params: { ...u, session_id: "first" } }]);
    const current = () => store.get().listing![0].sessions[0];
    const running = { type: "state", state: "running", turn_started_at: "2026-12-09T01:00:00Z" } as const;
    apply(running);
    const [changed, untouched] = store.get().listing!;
    expect(changed).not.toBe(a);
    expect(changed.sessions[0]).toEqual({
      ...session("first"),
      state: "running",
      turn_started_at: running.turn_started_at,
    });
    expect(a.sessions[0].state).toBe("idle");
    expect(changed.sessions[1]).toBe(a.sessions[1]);
    expect(untouched).toBe(b);
    const nextStart = "2026-12-09T01:00:05Z";
    const recency = Date.parse(nextStart) * 1000;
    apply({ type: "prompt", message_id: "next", turn_started_at: nextStart, sidebar_recency: recency });
    expect(current()).toMatchObject({ turn_started_at: nextStart, sidebar_recency: recency });
    apply({ type: "prompt", message_id: "steer", sidebar_recency: recency + 1 });
    expect(current()).toMatchObject({ turn_started_at: nextStart, sidebar_recency: recency + 1 });
    apply({ type: "prompt", message_id: "notice", from: "parent", from_label: "Parent", turn_started_at: nextStart });
    expect(current().sidebar_recency).toBe(recency + 1);
    apply({ type: "state", state: "idle" });
    expect(current()).not.toHaveProperty("turn_started_at");
    apply(running);
    apply({ type: "parked" });
    expect(current()).not.toHaveProperty("turn_started_at");
    expect(current().sidebar_recency).toBe(recency + 1);
  });

  it("keeps the section, collapse state, and closed families when a reconnect replaces the listing", () => {
    const store = createStore();
    expect(store.get().section).toBe("workspaces");
    store.setSection("archived");
    store.toggleCollapsed("archived", "a");
    store.toggleFamily("s");
    store.setListing([workspace("a")]);
    expect(store.get().section).toBe("archived");
    expect(store.get().collapsed.archived.has("a")).toBe(true);
    expect(store.get().closedFamilies.has("s")).toBe(true);
    store.toggleFamily("s");
    expect(store.get().closedFamilies.has("s")).toBe(false);
  });

  it("keeps the listing's reference when the catalog is set", () => {
    const store = createStore();
    store.setListing([workspace("a")]);
    const { listing } = store.get();
    store.setCatalog(catalog);
    expect(store.get().catalog).toBe(catalog);
    expect(store.get().listing).toBe(listing);
  });

  it("updates streaming file links when the session listing arrives after the transcript", () => {
    const store = createStore();
    store.loaded(store.loading("a"), {
      ...settings,
      history: [{ type: "text_delta", text: "[notes](notes.md) [theirs](/b/notes.md)\n\nStill writing\n" }],
      approvals: [],
      queued: [],
    });
    const firstBlock = () => {
      const tail = shown(store).tail;
      return tail?.kind === "reply" && tail.preview.stable[0].html.__html;
    };
    expect(firstBlock()).toContain("<p>notes theirs</p>");
    store.setListing([{ ...workspace("a"), sessions: [session("a")] }]);
    expect(firstBlock()).toContain('href="#a/files/notes.md"');
    expect(firstBlock()).not.toContain('href="#a/files//b/notes.md"');
    store.apply([
      { method: "session/created", params: { workspace_id: "a", ...session("b"), directory: "/b", worktree: "/b" } },
    ]);
    expect(firstBlock()).toContain('href="#a/files//b/notes.md"');
    store.apply([{ method: "session/archived", params: { session_id: "b" } }]);
    expect(firstBlock()).not.toContain('href="#a/files//b/notes.md"');
    store.apply([{ method: "session/archived", params: { session_id: "a" } }]);
    expect(firstBlock()).toContain("<p>notes theirs</p>");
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
    store.loaded(request, { ...settings, history, approvals: [approval], queued });
    expect([...shown(store).queued.keys()]).toEqual(["take", "drop", "pending"]);
    expect(shown(store).rows[1]).toMatchObject({ call: { kind: "active", tool_use_id: "call" } });
    expect(frontApproval(store.get(), "a")?.request_id).toBe("r1");
    store.apply([update("other", { type: "approval_answered", request_id: "r1" })]);
    expect(frontApproval(store.get(), "a")?.request_id).toBe("r1");
    expect(frontApproval(store.get(), "other")).toBeUndefined();
    expect(approvalCount(store.get(), "other")).toBe(0);
    expect(approvalCount(store.get(), "a")).toBe(1);
    store.apply([update("a", { ...approval, type: "approval", request_id: "another" })]);
    expect(approvalCount(store.get(), "a")).toBe(2);
    store.apply([update("a", { type: "approval_cancelled", request_id: "another" })]);
    expect(approvalCount(store.get(), "a")).toBe(1);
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
    expect(frontApproval(store.get(), "a")).toBe(before.approvals.get("r1"));
    history.push({ type: "text_delta", text: " two" }, take);
    store.loaded(refresh, {
      ...settings,
      history,
      approvals: [approval],
      queued: [{ message_id: "new", text: "New" }],
    });
    expect([...shown(store).queued.keys()]).toEqual(["new"]);
    expect(shown(store).rows.every((row, i) => row === before.rows[i])).toBe(true);
    expect(shown(store).rows[1]).toBe(before.rows[1]);
    const nextApproval = { ...approval, request_id: "r2" };
    store.loaded(store.loading("a"), { ...settings, history, approvals: [nextApproval], queued: [] });
    expect(shown(store).rows[1]).toBe(before.rows[1]);
    expect([...shown(store).approvals.keys()]).toEqual(["r2"]);
    expect(frontApproval(store.get(), "a")?.request_id).toBe("r2");
    expect(shown(store).rows[0]).toBe(before.rows[0]);
    store.apply([
      { method: "session/update", params: { session_id: "a", type: "approval_answered", request_id: "r2" } },
    ]);
    expect(shown(store).rows[1]).toBe(before.rows[1]);
    expect(frontApproval(store.get(), "a")).toBeUndefined();
    expect(approvalCount(store.get(), "a")).toBe(0);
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

  it("replaces selected settings and readings at the snapshot boundary", () => {
    const store = createStore();
    store.setListing([{ ...workspace("w"), sessions: [session("other"), session("a")] }]);
    const usage = [{ interval_seconds: 3600, used_percent: 12, resets_at: "2026-12-09T10:00:00Z" }];
    const context = { tokens: 10, window: 100 };
    const pending = { model: "other", effort: "high" };
    const snapshot = { ...settings, history: [], approvals: [], queued: [] };
    const loaded = () => {
      const load = store.get().load;
      if (!load || !("configuration" in load)) throw Error("not loaded");
      return load;
    };
    store.loaded(store.loading("a"), {
      ...snapshot,
      follow_ups: [{ message_id: "first", text: "original" }],
      pending,
      history: [
        { type: "usage", usage, time: "2026-12-09T09:00:00Z" },
        { type: "context", context },
      ],
    });
    const initial = loaded();
    expect(initial.follow_ups).toEqual([{ message_id: "first", text: "original" }]);
    const replace = (session_id: string, text?: string): Notification => ({
      method: "session/follow_ups",
      params: { session_id, follow_ups: text ? [{ message_id: "first", text }] : [] },
    });
    store.apply([replace("a", "edited"), replace("a"), replace("b", "other")]);
    expect(loaded().follow_ups).toEqual([]);
    store.apply([replace("a", "kept"), replace("b")]);
    expect(loaded().follow_ups).toEqual([{ message_id: "first", text: "kept" }]);
    expect(initial.configuration).toMatchObject({ model: "m", pending });
    expect(initial.usageStatus).toEqual({ usage, context, usageAt: "2026-12-09T09:00:00Z" });
    store.apply([delta("a", "text")]);
    expect(loaded().configuration).toBe(initial.configuration);
    expect(loaded().usageStatus).toBe(initial.usageStatus);
    const before = shown(store);
    const configured = (id: string, next?: typeof pending): Notification => ({
      method: "session/configured",
      params: { ...settings, session_id: id, pending: next },
    });
    store.apply([configured("other", pending), configured("a", { model: "later", effort: "low" })]);
    expect(store.get().listing?.[0].sessions[0].pending).toEqual(pending);
    expect(loaded().configuration.pending?.model).toBe("later");
    expect(shown(store)).toBe(before);
    store.apply([
      configured("other"),
      configured("a"),
      { method: "session/update", params: { session_id: "a", type: "context" } },
      { method: "session/update", params: { session_id: "a", type: "usage", usage: [], time: "2026-12-09T09:05:00Z" } },
    ]);
    expect(loaded().configuration.pending).toBeUndefined();
    expect(store.get().listing?.[0].sessions).toStrictEqual([session("other"), session("a")]);
    expect(loaded().usageStatus).toEqual({ usage: [], context: undefined, usageAt: "2026-12-09T09:05:00Z" });
    const refresh = store.loading("a");
    store.apply([
      configured("a", pending),
      { method: "session/update", params: { session_id: "a", type: "context", context } },
    ]);
    expect(loaded().configuration.pending).toBeUndefined();
    expect(loaded().usageStatus.context).toBeUndefined();
    store.loaded(refresh, snapshot);
    expect(loaded().follow_ups).toEqual([]);
    expect(loaded().usageStatus).toEqual({ usage: [] });
  });

  it("replaces inventory only at the selected session’s snapshot boundary", () => {
    const store = createStore();
    const update = (session_id: string, p: Update): Notification => ({
      method: "session/update",
      params: { session_id, ...p },
    });
    const p = { command: "cat", process_id: "one", started_at: "now", state: "background" } as const;
    const snap = { ...settings, history: [], queued: [], approvals: [] };
    store.loaded(store.loading("a"), snap);
    store.apply([
      update("a", { type: "processes", processes: [p] }),
      update("b", { type: "processes", processes: [] }),
    ]);
    expect(store.get().load).toMatchObject({ processes: [p] });
    const refresh = store.loading("a");
    store.apply([update("a", { type: "processes", processes: [] })]);
    expect(store.get().load).toMatchObject({ processes: [p] });
    store.loaded(refresh, snap);
    expect(store.get().load).toMatchObject({ processes: [] });
    store.loading("b");
    expect(store.get().load).not.toHaveProperty("processes");
  });
  it("drops a reply for a session no longer selected", () => {
    const store = createStore();
    const old = store.loading("a");
    store.loading("b");
    const current = store.loading("a");
    store.failed(old, "session not found");
    store.loaded(old, { ...settings, history: [], approvals: [], queued: [] });
    expect(store.get().load).toBe(current);
    store.unload();
    store.loaded(current, { ...settings, history: [], approvals: [], queued: [] });
    expect(store.get().load).toBeUndefined();
  });

  it("readThrough is the selected session's unread position once its load answers and the page is focused", () => {
    const store = createStore();
    store.setListing([{ ...workspace("a"), sessions: [{ ...session("s"), unread: 7 }, session("t")] }]);
    const request = store.loading("s");
    expect(readThrough(store.get(), "s", "focused")).toBeUndefined();
    store.loaded(request, { ...settings, history: [], approvals: [], queued: [] });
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
