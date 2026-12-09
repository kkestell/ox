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
  localStorage.setItem("ox.messages", JSON.stringify([["s", "keep"]]));
  const store = createStore();
  await installPromptStorage(store);
  expect(store.get().composerStorageError).toBeUndefined();
  localStorage.setItem("ox.drafts", JSON.stringify([{ id: "slot", form, text: " keep too ", images: ["absent"] }]));
  const next = createStore();
  await installPromptStorage(next);
  expect(next.get().composerStorageError).toBe(true);
  expect(next.get().drafts.get("slot")?.text).toBe(" keep too ");
  expect(composer(next.get(), "s").text).toBe("keep");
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
  expect(JSON.parse(localStorage.getItem("ox.messages")!)).toEqual([["s", "keep"]]);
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
  expect(composer(store.get(), "s").images).toBeUndefined();
  store.editComposer("s", "ready");
  expect(store.beginComposer("s", "send")?.kind).toBe("send");
});
