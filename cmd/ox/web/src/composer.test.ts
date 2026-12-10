import { expect, it } from "vitest";
import {
  decodeComposers,
  editPatch,
  eligible,
  emptyComposer,
  encodeComposers,
  primary,
  ready,
  restore,
  sendOnReturn,
} from "./composer.ts";
import type { ListedSession, SessionState } from "./protocol.ts";

it.each<SessionState>(["parked", "idle", "background", "running", "requires_action"])(
  "chooses the primary action in %s",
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
      expect(primary(session, draft)).toEqual({
        kind: blank && working ? "interrupt" : "send",
        enabled: !blank || working,
      });
      const paused = { ...session, paused: true };
      expect(primary(paused, draft)).toEqual(primary(session, draft));
      for (const action of ["queue", "stop_and_send"] as const) {
        expect(eligible(session, draft, action)).toBe(working && !blank);
        expect(eligible(paused, draft, action)).toBe(false);
        expect(eligible({ ...session, archived: true }, draft, action)).toBe(false);
      }
      expect(eligible(session, draft, "interrupt")).toBe(working);
      expect(primary({ ...paused, archived: true }, draft).enabled).toBe(false);
      expect(primary(session, { ...draft, pending: { kind: "interrupt" } }).enabled).toBe(false);
    }
  },
);
it("sends only for desktop Return without shift or composition", () => {
  expect(sendOnReturn("desktop", "Enter", false, false)).toBe(true);
  expect(sendOnReturn("desktop", "Enter", true, false)).toBe(false);
  expect(sendOnReturn("desktop", "Enter", false, true)).toBe(false);
  expect(sendOnReturn("phone", "Enter", false, false)).toBe(false);
  expect(sendOnReturn("desktop", "Escape", false, false)).toBe(false);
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
