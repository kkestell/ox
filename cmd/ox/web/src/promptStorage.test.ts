// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { wirePrompt } from "./composer.ts";
import { attachFiles, installPromptStorage } from "./promptStorage.ts";
import type { Workspace } from "./protocol.ts";
import { composer, createStore } from "./store.ts";

const form = { workspace_id: "w", harness: "pi", model: "m", effort: "", permission_mode: "manual", worktree: true };
const workspace: Workspace = {
  workspace_id: "w",
  path: "/w",
  created_at: "",
  sessions: [{ session_id: "s", label: "S", harness: "pi", directory: "/w", created_at: "", state: "idle" }],
};
afterEach(() => localStorage.clear());
it("hydrates text without IndexedDB and keeps usable text when referenced images cannot be read", async () => {
  localStorage.setItem(
    "ox.messages",
    JSON.stringify([
      ["s", "bad", [], 1],
      ["s", "keep"],
    ]),
  );
  const store = createStore();
  await installPromptStorage(store);
  expect(store.get().composerStorageError).toBeUndefined();
  expect(composer(store.get(), "s").text).toBe("keep");
  expect(localStorage.getItem("ox.messages")).toBeNull();
  expect(JSON.parse(localStorage.getItem("ox.prompt.session.s")!)).toEqual({ text: "keep", images: [] });
  localStorage.setItem(
    "ox.prompt.draft.slot",
    JSON.stringify({ created: 0, form, text: " keep too ", images: ["absent"] }),
  );
  const next = createStore();
  await installPromptStorage(next);
  expect(next.get().composerStorageError).toBe(true);
  expect(next.get().drafts.get("slot")?.text).toBe(" keep too ");
  expect(composer(next.get(), "s").text).toBe("keep");
});
it("migrates saved drafts in their original order without replacing an existing entry", async () => {
  localStorage.setItem(
    "ox.drafts",
    JSON.stringify([
      { id: "first", form, text: "old", images: [] },
      { id: "second", form, text: "keep too", images: [] },
    ]),
  );
  const saved = JSON.stringify({ created: 0, form, text: "new", images: [] });
  localStorage.setItem("ox.prompt.draft.first", saved);
  const store = createStore();
  await installPromptStorage(store);
  expect([...store.get().drafts.values()].map((draft) => draft.text)).toEqual(["new", "keep too"]);
  expect(localStorage.getItem("ox.drafts")).toBeNull();
  expect(localStorage.getItem("ox.prompt.draft.first")).toBe(saved);
  expect(JSON.parse(localStorage.getItem("ox.prompt.draft.second")!)).toEqual({
    created: 1,
    form,
    text: "keep too",
    images: [],
  });
});
it("migrates prompts that fit in storage once but not twice", async () => {
  const text = "x".repeat(900_000);
  const sessions = ["s", "t", "u"];
  localStorage.setItem("ox.messages", JSON.stringify(sessions.map((id) => [id, text])));
  localStorage.setItem("ox.prompt.draft.slot", JSON.stringify({ created: 0, form, text: "keep", images: [] }));
  const store = createStore();
  await installPromptStorage(store);
  expect(store.get().drafts.get("slot")?.text).toBe("keep");
  for (const id of sessions) expect(composer(store.get(), id).text.length).toBe(text.length);
  expect(localStorage.getItem("ox.messages")).toBeNull();
  expect(store.get().composerStorageError).toBeUndefined();
});
it("two pages save only the prompts they edit", async () => {
  localStorage.setItem("ox.prompt.session.s", JSON.stringify({ text: "send me", images: [] }));
  for (const [id, created] of [
    ["b", 2],
    ["a", 1],
  ] as const)
    localStorage.setItem(`ox.prompt.draft.${id}`, JSON.stringify({ created, form, text: id, images: [] }));
  const open = async () => {
    const store = createStore();
    store.setListing([
      { ...workspace, sessions: [workspace.sessions[0], { ...workspace.sessions[0], session_id: "t" }] },
    ]);
    await installPromptStorage(store);
    return store;
  };
  const first = await open();
  const second = await open();
  for (const page of [first, second]) expect([...page.get().drafts.keys()]).toEqual(["a", "b"]);

  first.settleComposer("s", first.beginComposer("s", "send")!);
  second.editComposer("t", "second page");
  let reloaded = (await open()).get();
  expect(reloaded.composers.has("s")).toBe(false);
  expect(composer(reloaded, "t").text).toBe("second page");
  expect(composer(second.get(), "s").text).toBe("send me");

  first.editComposer("s", "first page");
  const refused = second.beginComposer("s", "send")!;
  second.settleComposer("s", refused, "refused");
  second.editComposer("t", "second edit");
  reloaded = (await open()).get();
  expect(composer(reloaded, "s").text).toBe("first page");
  expect(composer(reloaded, "t").text).toBe("second edit");
  first.editComposer("t", "last edit");
  expect(composer((await open()).get(), "t").text).toBe("last edit");

  first.discardDraft("a");
  second.editPrompt({ kind: "draft", id: "b" }, () => ({ text: "beta edit" }));
  reloaded = (await open()).get();
  expect([...reloaded.drafts.keys()]).toEqual(["b"]);
  expect(reloaded.drafts.get("b")?.text).toBe("beta edit");
  second.setCatalog({
    commands: [],
    defaults: form,
    permission_modes: [],
    harnesses: { pi: { skills: true, models: [{ id: "m", name: "M", efforts: [{ id: "high", name: "High" }] }] } },
    ox_tools: { server: "ox", names: [] },
  });
  expect(second.get().drafts.get("a")?.form.effort).toBe("high");
  expect(localStorage.getItem("ox.prompt.draft.a")).toBeNull();

  const other = { workspace_id: "other", path: "/other", created_at: "", sessions: [] };
  for (const page of [first, second]) page.setListing([{ ...workspace, sessions: [] }, other]);
  second.editForm("b", { ...form, workspace_id: "other" });
  first.apply([{ method: "workspace/removed", params: { workspace_id: "w" } }]);
  expect(first.get().drafts.has("b")).toBe(false);
  const fresh = createStore();
  await installPromptStorage(fresh);
  expect(fresh.get().drafts.get("b")?.form.workspace_id).toBe("other");
  expect(fresh.get().drafts.get("b")?.text).toBe("beta edit");
  fresh.setListing([]);
  expect(localStorage.getItem("ox.prompt.draft.b")).toBeNull();
});
it("serializes overlapping reads, keeps images sendable when storage fails, and never publishes unwritten keys", async () => {
  const store = createStore();
  store.setListing([workspace]);
  await installPromptStorage(store);
  const target = { kind: "session", id: "s" } as const;
  const gate = Promise.withResolvers<ArrayBuffer>();
  const start = Promise.withResolvers<void>();
  const first = {
    size: 4,
    arrayBuffer: () => {
      start.resolve();
      return gate.promise;
    },
  } as File;
  const second = { size: 4, arrayBuffer: async () => new Uint8Array([255, 216, 255, 2]).buffer } as File;
  store.editComposer("s", "keep");
  const a = attachFiles(store, target, [first]);
  const b = attachFiles(store, target, [second]);
  await start.promise;
  expect(store.beginComposer("s", "send")).toBeUndefined();
  gate.resolve(new Uint8Array([255, 216, 255, 1]).buffer);
  await Promise.all([a, b]);
  const prompt = store.beginComposer("s", "send");
  expect(prompt?.kind === "send" && wirePrompt(prompt)).toEqual({ text: "keep", images: ["/9j/AQ==", "/9j/Ag=="] });
  expect(JSON.parse(localStorage.getItem("ox.prompt.session.s")!)).toEqual({ text: "keep", images: [] });
});
it("drops a late file read when its originating editor was archived and reopened", async () => {
  const store = createStore();
  store.setListing([workspace]);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<ArrayBuffer>();
  const read = attachFiles(store, { kind: "session", id: "s" }, [
    {
      size: 3,
      arrayBuffer: () => {
        started.resolve();
        return gate.promise;
      },
    } as File,
  ]);
  await started.promise;
  store.apply([
    { method: "session/archived", params: { session_id: "s" } },
    { method: "session/unarchived", params: { session_id: "s" } },
  ]);
  gate.resolve(new Uint8Array([255, 216, 255]).buffer);
  await read;
  expect(composer(store.get(), "s").items).toBeUndefined();
  store.editComposer("s", "ready");
  expect(store.beginComposer("s", "send")?.kind).toBe("send");
});
