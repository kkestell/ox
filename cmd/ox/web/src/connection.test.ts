import { describe, expect, it, vi } from "vitest";
import { type Call, takeBatch } from "./connection.ts";

const notification = (n: number) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { n } });
const response = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, result: { id } });

const call = (): Call => ({ resolve: vi.fn(), reject: vi.fn() });

describe("takeBatch", () => {
  it("ends a batch at a response, leaving the lines after it queued", () => {
    const pending = new Map([[1, call()]]);
    const resolve = pending.get(1)!.resolve;
    const lines = [notification(1), notification(2), response(1), notification(3)];
    const { notifications, settle } = takeBatch(lines, pending);
    expect(notifications.map((n) => n.params)).toEqual([{ n: 1 }, { n: 2 }]);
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
    expect(notifications.map((n) => n.params)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(settle).toBeUndefined();
    expect(lines).toEqual([]);
  });
});
