// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { type Call, connect, takeBatch } from "./connection.ts";

const params = (n: number) => ({ session_id: "s", type: "text_delta", text: String(n) });
const notification = (n: number) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: params(n) });
const response = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, result: { id } });

const call = (): Call => ({ resolve: vi.fn(), reject: vi.fn() });

it("settles a reply before delivering later notifications on the next frame", async () => {
  vi.useFakeTimers();
  class Source extends EventTarget {
    onmessage?: (event: MessageEvent) => void;
    constructor() {
      super();
      source = this;
    }
  }
  let source!: Source;
  vi.stubGlobal("EventSource", Source);
  vi.stubGlobal("fetch", async () => ({ ok: true }));
  try {
    const events: unknown[] = [];
    connect({
      onConnect: (call) => {
        void call("workspace/list", {}).then(() => events.push("reply"));
      },
      onLink() {},
      onNotifications: (batch) => events.push(...batch.map((n) => n.params)),
    });
    source.dispatchEvent(new MessageEvent("connection", { data: "connection" }));
    for (const data of [notification(1), response(1), notification(2)])
      source.onmessage!(new MessageEvent("message", { data }));
    vi.advanceTimersToNextFrame();
    await Promise.resolve();
    vi.advanceTimersByTime(1);
    expect(events).toEqual([params(1), "reply"]);
    vi.advanceTimersToNextFrame();
    expect(events).toEqual([params(1), "reply", params(2)]);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe("takeBatch", () => {
  it("ends a batch at a response, leaving the lines after it queued", () => {
    const pending = new Map([[1, call()]]);
    const resolve = pending.get(1)!.resolve;
    const unknown = JSON.stringify({ jsonrpc: "2.0", method: "toString", params: {} });
    const lines = [notification(1), unknown, notification(2), response(1), notification(3)];
    const { notifications, settle } = takeBatch(lines, pending);
    expect(notifications).toEqual([JSON.parse(notification(1)), JSON.parse(notification(2))]);
    expect(pending.size).toBe(0);
    expect(resolve).not.toHaveBeenCalled();
    settle!();
    expect(resolve).toHaveBeenCalledWith({ id: 1 });
    expect(lines).toEqual([notification(3)]);
  });

  it("takes every line when all are notifications", () => {
    const lines = [notification(1), notification(2)];
    const { notifications, settle } = takeBatch(lines, new Map());
    expect(notifications).toHaveLength(2);
    expect(settle).toBeUndefined();
    expect(lines).toEqual([]);
  });

  it("skips a response to no pending call", () => {
    const lines = [notification(1), response(7), notification(2)];
    const { notifications, settle } = takeBatch(lines, new Map());
    expect(notifications.map((n) => n.params)).toEqual([params(1), params(2)]);
    expect(settle).toBeUndefined();
    expect(lines).toEqual([]);
  });
});
