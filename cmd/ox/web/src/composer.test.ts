import { expect, it } from "vitest";
import {
  cluster,
  decodeComposers,
  editPatch,
  eligible,
  emptyComposer,
  encodeComposers,
  keyAction,
  ready,
  restore,
  returnAction,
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
      expect(returnAction(session)).toBe(working ? "queue" : "send");
      expect(returnAction(paused)).toBe("send");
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
  expect(returnAction()).toBe("send");
});
it.each([
  [{}, "send", "queue"],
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
      expect(keyAction(layout, event, "send")).toBe(layout === "desktop" && !isComposing ? idle : undefined);
      expect(keyAction(layout, event, "queue")).toBe(layout === "desktop" && !isComposing ? working : undefined);
    }
  }
});
it.each(["send", "queue", "stop_and_send"] as const)(
  "persists %s image keys ahead of current ones and gates pending reads or oversized restores",
  (kind) => {
    const first = { key: "one", bytes: new Uint8Array(10 << 20), type: "image/png" };
    const next = { ...first, key: "two", bytes: new Uint8Array(1) };
    expect(ready({ text: "", images: [first] })).toBe(true);
    expect(ready({ text: "x", reading: new Set([Symbol()]) })).toBe(false);
    expect(ready({ text: "", images: [first, next] })).toBe(false);
    const saved = encodeComposers(
      new Map([["s", { text: "later", images: [next], pending: { kind, text: "", images: [first] } }]]),
    );
    expect(JSON.parse(saved)).toEqual([["s", "later", ["one", "two"]]]);
    expect(restore("", "later")).toBe("later");
  },
);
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
  const saved = encodeComposers(
    new Map([
      ["a", { text: "next", pending: { kind: "send", text: "first" }, error: "error" }],
      ["b", emptyComposer],
      ["c", { text: " draft ", pending: { kind: "interrupt" } }],
    ]),
  );
  expect(JSON.parse(saved)).toEqual([
    ["a", "first\nnext"],
    ["c", " draft "],
  ]);
  expect(decodeComposers(saved)).toEqual(
    new Map([
      ["a", { text: "first\nnext" }],
      ["c", { text: " draft " }],
    ]),
  );
  for (const invalid of [null, "not JSON", "{}", '[null,[1,"x"],["a",1],["b",""]]'])
    expect(decodeComposers(invalid).size).toBe(0);
});
