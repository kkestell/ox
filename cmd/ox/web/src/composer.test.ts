import { expect, it } from "vitest";
import {
  canSteer,
  cluster,
  decodeComposer,
  editLastOnUp,
  editPatch,
  eligible,
  emptyComposer,
  keyAction,
  queueEditor,
  queueView,
  ready,
  restore,
  storedComposer,
} from "./composer.ts";
import type { ListedSession, SessionState } from "./protocol.ts";

it.each<SessionState>(["parked", "idle", "background", "running", "requires_action"])(
  "chooses the cluster and gates prompt operations in %s",
  (state) => {
    const session: ListedSession = {
      session_id: "a",
      label: "A",
      harness: "pi",
      created_at: "",
      directory: "/a",
      state,
    };
    const working = state === "running" || state === "requires_action";
    for (const text of ["", " \n\t", "send me"]) {
      const draft = { text };
      const blank = !text.trim();
      const paused = { ...session, paused: true };
      const view = `${working ? "working" : "idle"}-${blank ? "empty" : "typed"}`;
      expect(cluster(session, draft)).toBe(view);
      expect(cluster(paused, draft)).toBe(view);
      expect(canSteer(session)).toBe(working);
      expect(canSteer(paused)).toBe(false);
      for (const kind of ["send", "queue", "stop_and_send"] as const) {
        expect(eligible(session, draft, kind)).toBe(!blank && (working || kind === "send"));
        expect(eligible(paused, draft, kind)).toBe(!blank && kind === "send");
        expect(eligible({ ...session, archived: true }, draft, kind)).toBe(false);
        expect(eligible(session, { ...draft, pending: { kind: "interrupt" } }, kind)).toBe(false);
        expect(eligible(session, { ...draft, reading: new Set([Symbol()]) }, kind)).toBe(false);
      }
      expect(eligible(session, draft, "interrupt")).toBe(working);
    }
  },
);
it("shows the starting state instead of a send action during creation", () => {
  expect(cluster(undefined, { text: "draft" }, true)).toBe("starting");
  expect(canSteer()).toBe(false);
});
it.each([
  [{}, "send", "send"],
  [{ shiftKey: true }, undefined, undefined],
  [{ metaKey: true }, "send", "send"],
  [{ ctrlKey: true }, "send", "send"],
  [{ metaKey: true, shiftKey: true }, undefined, "stop_and_send"],
  [{ altKey: true }, undefined, undefined],
  [{ key: "Escape" }, undefined, undefined],
] as const)("handles Return modifiers %o only on desktop outside composition", (mods, idle, working) => {
  for (const layout of ["desktop", "phone"] as const) {
    for (const isComposing of [true, false]) {
      const event = {
        key: "Enter",
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        ...mods,
        isComposing,
      };
      expect(keyAction(layout, event, false)).toBe(layout === "desktop" && !isComposing ? idle : undefined);
      expect(keyAction(layout, event, true)).toBe(layout === "desktop" && !isComposing ? working : undefined);
    }
  }
});
it.each(["send", "queue", "stop_and_send"] as const)(
  "persists %s image keys ahead of current ones and gates pending reads or oversized restores",
  (kind) => {
    const first = { key: "one", bytes: new Uint8Array(10 << 20), type: "image/png" };
    const next = { ...first, key: "two", bytes: new Uint8Array(1) };
    expect(ready({ text: "", items: [first] })).toBe(true);
    expect(ready({ text: "x", reading: new Set([Symbol()]) })).toBe(false);
    expect(ready({ text: "", items: [first, next] })).toBe(false);
    const saved = storedComposer({ text: "later", items: [next], pending: { kind, text: "", items: [first] } });
    expect(saved).toEqual({ text: "later", images: ["one", "two"] });
    const load = (keys: unknown) => (Array.isArray(keys) ? keys.map((key) => (key === "one" ? first : next)) : []);
    expect(decodeComposer(JSON.stringify(saved), load)).toEqual({ text: "later", items: [first, next] });
    expect(restore("", "later")).toBe("later");
  },
);
it.each([
  { name: "empty box", expected: true },
  { name: "text", draft: { text: "draft" } },
  { name: "images only", draft: { text: "", items: [{ key: "one", bytes: new Uint8Array(1), type: "image/png" }] } },
  { name: "image read in progress", draft: { text: "", reading: new Set([Symbol()]) } },
  { name: "open command menu", menuOpen: true },
  { name: "Shift", event: { shiftKey: true } },
  { name: "Alt", event: { altKey: true } },
  { name: "Control", event: { ctrlKey: true } },
  { name: "Meta", event: { metaKey: true } },
  { name: "composition", event: { isComposing: true } },
  { name: "another key", event: { key: "ArrowDown" } },
])("gates the up-arrow queued edit: $name", ({ event, draft = emptyComposer, menuOpen = false, expected = false }) => {
  const key = {
    key: "ArrowUp",
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    ...event,
  } as KeyboardEvent;
  expect(editLastOnUp(key, draft, menuOpen)).toBe(expected);
});
it("collapses past three queued rows unless expanded or editing", () => {
  const rows = ["a", "b", "c", "d"].map((text) => ({ message_id: text, text }));
  expect(queueView(rows.slice(0, 3), false, false)).toBe("rows");
  expect(queueView(rows, false, false)).toBe("collapsed");
  expect(queueView(rows, true, false)).toBe("expanded");
  expect(queueView(rows, false, true)).toBe("rows");
});
it("projects queued text, retained images and local edits without taking the draft", () => {
  const row = { message_id: "a", text: "queued", images: ["one", "two"] };
  expect(queueEditor(row, { items: [], removed: [] })).toEqual({
    text: "queued",
    items: [],
    storedIds: ["one", "two"],
  });
  const image = { key: "new", bytes: new Uint8Array([1]), type: "image/png" };
  expect(queueEditor(row, { text: "", items: [image], removed: ["one"] })).toEqual({
    text: "",
    items: [image],
    storedIds: ["two"],
  });
});
it("patches only changed follow-up fields and refuses empty or unchanged prompts", () => {
  const row = { message_id: "a", text: "", images: ["one", "two"] };
  expect(editPatch(row, undefined, [], [])).toBeUndefined();
  expect(editPatch(row, " ", ["one", "two"], [])).toBeUndefined();
  expect(editPatch(row, undefined, ["one"], [])).toEqual({ remove_image_ids: ["one"] });
  expect(editPatch(row, "new", [], [])).toEqual({ text: "new" });
  expect(editPatch(row, undefined, ["two"], [{ key: "new", bytes: new Uint8Array([1]), type: "image/png" }])).toEqual({
    remove_image_ids: ["two"],
    images: ["AQ=="],
  });
});
it("restores the taken text ahead of later editing and saves only unsent text", () => {
  expect(restore("first", "")).toBe("first");
  expect(restore("first", "next")).toBe("first\nnext");
  const saved = storedComposer({ text: "next", pending: { kind: "send", text: "first" }, error: "error" });
  expect(saved).toEqual({ text: "first\nnext", images: [] });
  expect(storedComposer(emptyComposer)).toBeUndefined();
  expect(storedComposer({ text: " draft ", pending: { kind: "interrupt" } })).toEqual({ text: " draft ", images: [] });
  expect(decodeComposer(JSON.stringify(saved), () => [])).toEqual({ text: "first\nnext" });
  for (const invalid of [null, "not JSON", "{}", '{"text":1,"images":[]}', '{"text":"","images":[]}'])
    expect(decodeComposer(invalid, () => [])).toBeUndefined();
});
