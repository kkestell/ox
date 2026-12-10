// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { connect } from "./connection.ts";

const params = (n: number) => ({ session_id: "s", type: "text_delta", text: String(n) });
const notification = (n: number) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: params(n) });

it("closes a replaced stream that fires again and keeps the current one", () => {
  vi.useFakeTimers();
  const sources: Source[] = [];
  class Source extends EventTarget {
    onmessage?: (event: MessageEvent) => void;
    onerror?: () => void;
    close = vi.fn();
    constructor() {
      super();
      sources.push(this);
    }
  }
  vi.stubGlobal("EventSource", Source);
  vi.stubGlobal("fetch", async () => ({ ok: true }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  try {
    let connected = 0;
    const links: string[] = [];
    const delivered: unknown[] = [];
    connect({
      onConnect: () => connected++,
      onLink: (link) => links.push(link),
      onNotifications: (batch) => delivered.push(...batch.map((n) => n.params)),
    });
    const replaced = sources.at(-1)!;
    replaced.dispatchEvent(new MessageEvent("connection", { data: "first" }));
    document.dispatchEvent(new Event("visibilitychange"));
    const current = sources.at(-1)!;
    const made = sources.length;
    expect(replaced.close).toHaveBeenCalledTimes(1);

    replaced.onerror!();
    expect(replaced.close).toHaveBeenCalledTimes(2);
    expect(current.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(sources.length).toBe(made);
    expect(links).toEqual(["connected"]);

    replaced.dispatchEvent(new MessageEvent("connection", { data: "stale" }));
    replaced.onmessage!(new MessageEvent("message", { data: notification(1) }));
    current.dispatchEvent(new MessageEvent("connection", { data: "second" }));
    current.onmessage!(new MessageEvent("message", { data: notification(2) }));
    vi.advanceTimersToNextFrame();
    expect(delivered).toEqual([params(2)]);
    expect(links).toEqual(["connected", "connected"]);
    expect(connected).toBe(2);
  } finally {
    visibility.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("keeps reopening a dropped stream, waiting as long as the link has been down, up to 30 seconds", () => {
  vi.useFakeTimers();
  const opened: number[] = [];
  const sources: Source[] = [];
  class Source extends EventTarget {
    onmessage?: (event: MessageEvent) => void;
    onerror?: () => void;
    close = vi.fn();
    constructor() {
      super();
      opened.push(Date.now());
      sources.push(this);
    }
  }
  vi.stubGlobal("EventSource", Source);
  try {
    const links: string[] = [];
    connect({ onConnect() {}, onLink: (link) => links.push(link), onNotifications() {} });
    const start = Date.now();
    sources[0].dispatchEvent(new MessageEvent("connection", { data: "first" }));
    while (Date.now() - start < 120_000) {
      sources.at(-1)!.onerror!();
      vi.advanceTimersToNextTimer();
    }
    expect(opened.map((at) => at - start).slice(1)).toEqual([
      1000, 2000, 4000, 8000, 16000, 32000, 62000, 92000, 122000,
    ]);
    expect(new Set(links)).toEqual(new Set(["connected", "reconnecting"]));
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
